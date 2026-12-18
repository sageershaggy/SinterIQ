import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, BookOpen, Fingerprint, ScanLine } from 'lucide-react';
import { api, json, type Session } from './api';
import type { ThemeId } from '../shared/appearance';
import { applyPalette } from './palette';
import { Brand, Alert, Spinner } from './ui';
import './Login.css';

type Mode = 'signin' | 'signup' | 'forgot';
const HEADINGS: Record<Mode, { title: string; lead: string }> = {
  signin: { title: 'Sign in', lead: 'Welcome to IMT.' },
  signup: {
    title: 'Create an account',
    lead: 'Use your work email. We will send you a link to set your password.',
  },
  forgot: {
    title: 'Reset your password',
    lead: 'Enter your email. We will send you a link to set a new password.',
  },
};
/** Signup and forgot never say whether an address has an account, so both end the same way. */
const SENT = 'Check your inbox. If that email address is eligible, a link is on its way.';

export function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [product, setProduct] = useState('IMT');
  useEffect(() => {
    let current = true;
    void api<{ product_name: string; theme: ThemeId }>('/workspace/public')
      .then((data) => {
        if (!current) return;
        setProduct(data.product_name);
        applyPalette(data.theme);
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, []);
  useEffect(() => {
    document.title = product + ' — Sign in';
  }, [product]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [mode, setMode] = useState<Mode>('signin'),
    [remember, setRemember] = useState(false),
    [sent, setSent] = useState(false);
  const switchTo = (next: Mode) => {
    setMode(next);
    setError('');
    setSent(false);
  };
  async function requestLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const data = new FormData(event.currentTarget);
    try {
      await api(mode === 'signup' ? '/auth/signup' : '/auth/forgot', {
        method: 'POST',
        body: json(
          mode === 'signup'
            ? { name: data.get('name'), email: data.get('email') }
            : { email: data.get('email') },
        ),
      });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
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
    <LoginShell product={product}>
      <div className="login-card-head">
        <span className="eyebrow">LET’S GET TO WORK</span>
        <h2>{HEADINGS[mode].title}</h2>
        <p className="muted">{mode === 'signin' ? 'Welcome to ' + product + '.' : HEADINGS[mode].lead}</p>
      </div>
      {mode !== 'signin' && sent ? (
        <div className="login-sent" role="status">
          <p>{SENT}</p>
          <TipButton tip="Return to the sign-in form." type="button" className="button" onClick={() => switchTo('signin')}>
            Back to sign in
          </TipButton>
        </div>
      ) : mode !== 'signin' ? (
        <form onSubmit={requestLink}>
          {mode === 'signup' && (
            <label>
              Name
              <input name="name" required maxLength={120} autoComplete="name" autoFocus />
            </label>
          )}
          <label>
            {mode === 'signup' ? 'Work email' : 'Email'}
            <input
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="email"
              autoFocus={mode === 'forgot'}
            />
          </label>
          {error && <Alert>{error}</Alert>}
          <TipButton tip="Submit this account request." className="button primary" disabled={busy}>
            {busy ? (
              <Spinner text="Please wait…" />
            ) : (
              <>
                Send link
                <ArrowRight size={17} aria-hidden="true" />
              </>
            )}
          </TipButton>
          <div className="login-links">
            <TipButton tip="Return to the sign-in form." type="button" className="text-button" onClick={() => switchTo('signin')}>
              Back to sign in
            </TipButton>
          </div>
        </form>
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
            <small>Leave this off on a shared computer: you are signed out after 12 hours.</small>
          </div>
          {error && <Alert>{error}</Alert>}
          <TipButton tip="Sign in with the account details above." className="button primary" disabled={busy}>
            {busy ? (
              <Spinner text="Please wait…" />
            ) : (
              <>
                Sign in
                <ArrowRight size={17} aria-hidden="true" />
              </>
            )}
          </TipButton>
          <div className="login-links">
            <TipButton tip="Open the password reset form." type="button" className="text-button" onClick={() => switchTo('forgot')}>
              Forgot password?
            </TipButton>
            <TipButton tip="Open the account registration form." type="button" className="text-button" onClick={() => switchTo('signup')}>
              Create an account
            </TipButton>
          </div>
        </form>
      )}
    </LoginShell>
  );
}

/** The two-panel page that sign-in and set-password share. */
export function LoginShell({ children, product = 'IMT' }: { children: ReactNode; product?: string }) {
  return (
    <div className="login-page">
      <section className="login-story">
        <Brand product={product} />
        <div className="login-story-main">
          <span className="eyebrow light">INNOVISTA MARKETING TOOL</span>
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
            <Brand product={product} />
          </div>
          {children}
          <p className="fine-print">
            Your session is protected. Project access is shared with your workspace team.
          </p>
        </div>
      </section>
    </div>
  );
}
