import { TipButton } from './ui/InfoTip';
import { useState, type FormEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { api, json, type Session } from './api';
import { Alert, Spinner } from './ui';
import { LoginShell } from './Login';

export const SET_PASSWORD_HASH = '#set-password=';

/** Opened from an emailed invite or reset link. The token lives in the URL hash only. */
export function SetPassword({
  token,
  onDone,
}: {
  token: string;
  onDone: (session: Session) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [remember, setRemember] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password') || '');
    if (password !== String(data.get('confirm') || '')) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const session = await api<Session>('/auth/set-password', {
        method: 'POST',
        body: json({ token, password, remember }),
      });
      // Drop the used token from the address bar and history before opening the workspace.
      history.replaceState(null, '', location.pathname + location.search);
      onDone(session);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoginShell>
      <div className="login-card-head">
        <span className="eyebrow">WELCOME</span>
        <h2>Set your password</h2>
        <p className="muted">Choose a password of at least 15 characters.</p>
      </div>
      <form onSubmit={submit}>
        <label>
          New password
          <input
            name="password"
            type="password"
            required
            minLength={15}
            maxLength={128}
            autoComplete="new-password"
            autoFocus
          />
        </label>
        <label>
          Confirm
          <input
            name="confirm"
            type="password"
            required
            minLength={15}
            maxLength={128}
            autoComplete="new-password"
          />
        </label>
        <div className="login-remember">
          <label>
            <input
              type="checkbox"
              name="remember"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            Keep me signed in for 30 days
          </label>
          <small>Leave this off on a shared computer: you are signed out after 12 hours.</small>
        </div>
        {error && <Alert>{error}</Alert>}
        <TipButton tip="Save your new account password." className="button primary" disabled={busy}>
          {busy ? (
            <Spinner text="Please wait…" />
          ) : (
            <>
              Set password
              <ArrowRight size={17} aria-hidden="true" />
            </>
          )}
        </TipButton>
      </form>
    </LoginShell>
  );
}
