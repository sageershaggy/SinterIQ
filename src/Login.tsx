import { useState, type FormEvent } from 'react';
import { ArrowRight, BookOpen, Fingerprint, ScanLine } from 'lucide-react';
import { api, json, type Session } from './api';
import { Brand, Alert, Spinner } from './ui';
import './Login.css';

/** Task 5 fills in the sign-up and forgot-password forms. */
type Mode = 'signin' | 'signup' | 'forgot';

export function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [mode, setMode] = useState<Mode>('signin'),
    [remember, setRemember] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const data = new FormData(event.currentTarget);
    try {
      onLogin(
        await api<Session>('/auth/login', {
          method: 'POST',
          body: json({
            username: data.get('username'),
            password: data.get('password'),
            remember,
          }),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <section className="login-story">
        <Brand />
        <div className="login-story-main">
          <span className="eyebrow light">INNOVISTA RESEARCH AI</span>
          <h1>
            Better context.
            <br />
            Clearer decisions.
          </h1>
          <p>Turn what you know about your business into research you can act on.</p>
          <div className="login-features">
            <span>
              <BookOpen aria-hidden="true" />
              Train with your knowledge
            </span>
            <span>
              <ScanLine aria-hidden="true" />
              Qualify with evidence
            </span>
            <span>
              <Fingerprint aria-hidden="true" />
              Keep every decision traceable
            </span>
          </div>
        </div>
        <small>Your research, in context.</small>
      </section>
      <section className="login-form">
        <div className="login-card">
          <div className="login-mobile-brand">
            <Brand />
          </div>
          <div className="login-card-head">
            <span className="eyebrow">LET’S GET TO WORK</span>
            <h2>Sign in</h2>
            <p className="muted">Welcome to Innovista Research AI.</p>
          </div>
          {mode !== 'signin' ? (
            <div>
              <p className="muted">
                {mode === 'signup'
                  ? 'Account sign-up is coming soon.'
                  : 'Password reset is coming soon.'}
              </p>
              <button type="button" className="button" onClick={() => setMode('signin')}>
                Back to sign in
              </button>
            </div>
          ) : (
            <form onSubmit={submit}>
              <label>
                Email or username
                <input name="username" required maxLength={120} autoComplete="username" autoFocus />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  required
                  maxLength={128}
                  autoComplete="current-password"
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
                <small>
                  Leave this off on a shared computer: you are signed out after 12 hours.
                </small>
              </div>
              {error && <Alert>{error}</Alert>}
              <button className="button primary" disabled={busy}>
                {busy ? (
                  <Spinner text="Please wait…" />
                ) : (
                  <>
                    Sign in
                    <ArrowRight size={17} aria-hidden="true" />
                  </>
                )}
              </button>
              <div className="login-links">
                <button type="button" className="text-button" onClick={() => setMode('forgot')}>
                  Forgot password?
                </button>
                <button type="button" className="text-button" onClick={() => setMode('signup')}>
                  Create an account
                </button>
              </div>
            </form>
          )}
          <p className="fine-print">
            Your session is protected. Project access is shared with your workspace team.
          </p>
        </div>
      </section>
    </div>
  );
}
