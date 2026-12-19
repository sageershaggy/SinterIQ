import { useEffect, useState } from 'react';
import { Mail, Send } from 'lucide-react';
import type { SystemEmailSettings as Settings } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, PageHelp, Spinner } from './ui';

/** The sender for sign-up and password links. Lead outreach uses each project's own mailbox. */
export function SystemEmailSettings({ notify }: { notify: (message: string) => void }) {
  const [form, setForm] = useState<Settings | null>(null),
    [password, setPassword] = useState(''),
    [to, setTo] = useState(''),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    api<Settings>('/settings/system-email')
      .then((value) => {
        if (!cancelled) setForm(value);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          <Mail size={20} />
          System email
        </h2>
        {form && (
          <Badge value={form.configured ? 'ready' : 'draft'}>
            {form.configured ? 'Ready to send' : 'Not configured'}
          </Badge>
        )}
      </div>
      <p className="muted">Sends account links, Monday summaries and bulk AI verification codes. Project outreach uses the project mailbox.</p>
      <PageHelp id="settings:system-email" role="admin" compact />
      {error && <Alert>{error}</Alert>}
      {!form ? (
        !error && <Spinner text="Loading system email…" />
      ) : (
        <form
          className="form-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy('save');
            setError('');
            try {
              const saved = await api<Settings>('/settings/system-email', {
                method: 'PUT',
                body: json({
                  host: form.host,
                  port: form.port,
                  username: form.username,
                  password,
                  from_email: form.from_email,
                  from_name: form.from_name,
                }),
              });
              setForm(saved);
              setPassword('');
              notify('System email saved.');
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy('');
            }
          }}
        >
          <div className="form-grid">
            <label>
              SMTP host
              <input
                value={form.host}
                onChange={(e) => setForm({ ...form, host: e.target.value })}
                maxLength={253}
                placeholder="mail.example.com"
              />
            </label>
            <label>
              Port
              <select
                value={String(form.port)}
                onChange={(e) =>
                  setForm({ ...form, port: Number(e.target.value), secure: e.target.value === '465' })
                }
              >
                <option value="465">465 — TLS</option>
                <option value="587">587 — STARTTLS</option>
              </select>
            </label>
          </div>
          <div className="form-grid">
            <label>
              Username
              <input
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                maxLength={200}
                autoComplete="off"
                placeholder="noreply@example.com"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                maxLength={400}
                autoComplete="new-password"
                placeholder={form.password_set ? 'Saved · leave blank to keep' : 'Mailbox password'}
              />
              <small>Encrypted at rest and never shown again.</small>
            </label>
          </div>
          <div className="form-grid">
            <label>
              From name
              <input
                value={form.from_name}
                onChange={(e) => setForm({ ...form, from_name: e.target.value })}
                maxLength={120}
                placeholder="IMT"
              />
            </label>
            <label>
              From address
              <input
                type="email"
                value={form.from_email}
                onChange={(e) => setForm({ ...form, from_email: e.target.value })}
                maxLength={200}
                placeholder="noreply@example.com"
              />
            </label>
          </div>
          {form.last_error && <Alert>Last send failed: {form.last_error}</Alert>}
          <div className="form-actions">
            <input
              type="email"
              aria-label="Send the test email to"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              maxLength={200}
              placeholder="Send the test to"
            />
            <ActionWithTip id="settings.system_email_test">
              <button
                type="button"
                className="button secondary"
                disabled={!!busy || !form.configured || !to}
                onClick={async () => {
                  setBusy('test');
                  setError('');
                  try {
                    const result = await api<{ sent_to: string }>('/settings/system-email/test', {
                      method: 'POST',
                      body: json({ to }),
                    });
                    notify('Test email sent to ' + result.sent_to + '.');
                  } catch (err) {
                    setError((err as Error).message);
                  } finally {
                    setBusy('');
                    api<Settings>('/settings/system-email').then(setForm, () => undefined);
                  }
                }}
              >
                <Send size={16} />
                Send test email
              </button>
            </ActionWithTip>
            <ActionWithTip id="settings.system_email_save">
              <button className="button" disabled={!!busy}>
                Save
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}
