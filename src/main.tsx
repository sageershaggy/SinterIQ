import { TipButton } from './ui/InfoTip';
import { StrictMode, useCallback, useEffect, useRef, useState, Component, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, setSession, type Session } from './api';
import { Brand, Spinner, Alert } from './ui';
import { InitialManager } from './InitialManager';
import { Login } from './Login';
import { SetPassword, SET_PASSWORD_HASH } from './SetPassword';
import App from './App';
import { GuideContext } from './GuideContext';
import type { GuideMode } from '../shared/guides';
import { captureHash, type CapturedPost } from '../shared/extension-capture';
import { claimCapture } from './extensionBridge';
import { ExtensionCapture } from './ExtensionCapture';
import { initTheme } from './theme';
import { applyPalette, initAppearance } from './palette';
import './index.css';
import './CheckProgress.css';
import './CompanyFilterBuilder.css';
import './CalmLayout.css';

initTheme();
initAppearance();

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="boot">
        <Brand />
        <Alert>The workspace could not be displayed. Your saved data is safe.</Alert>
        <TipButton tip="Load the workspace again." className="button primary" onClick={() => location.reload()}>
          Reload workspace
        </TipButton>
      </div>
    ) : (
      this.props.children
    );
  }
}
function Root() {
  const [setup,setSetup] = useState(() => /^#setup\/([a-f0-9]{48})$/.exec(window.location.hash)?.[1]);
  useEffect(() => {
    if (setup) history.replaceState(null, '', window.location.pathname);
  },[setup]);
  const [session, updateSession] = useState<Session | null>(null);
  const guideVersion = useRef(0);
  const applyGuideMode = useCallback((mode: GuideMode) => {
    updateSession((current) =>
      current?.user && current.guide_mode !== 'sandbox' && current.guide_mode !== mode
        ? { ...current, guide_mode: mode }
        : current,
    );
  }, []);
  const setEnabled = useCallback(
    (enabled: boolean) => {
      guideVersion.current += 1;
      applyGuideMode(enabled ? 'reader' : 'off');
    },
    [applyGuideMode],
  );
  const onGuideMode = useCallback(
    (mode: GuideMode, version?: number) => {
      if (version !== undefined && version !== guideVersion.current) return;
      applyGuideMode(mode);
    },
    [applyGuideMode],
  );
  const getGuideVersion = useCallback(() => guideVersion.current, []);
  const [error, setError] = useState('');
  const [capturing, setCapturing] = useState(() => window.location.hash === captureHash);
  const linkToken = () =>
    window.location.hash.startsWith(SET_PASSWORD_HASH)
      ? window.location.hash.slice(SET_PASSWORD_HASH.length)
      : '';
  const [passwordToken, setPasswordToken] = useState(linkToken);
  const claimed = useRef<Promise<CapturedPost | null>>(null);
  const claim = useCallback(() => claimed.current ??= claimCapture(), []);
  const loaded = (s: Session) => {
    guideVersion.current += 1;
    if (s.workspace_theme) applyPalette(s.workspace_theme);
    setSession(s);
    updateSession(s);
  };
  const boot = () => {
    setError('');
    api<Session>('/auth/me')
      .then(loaded)
      .catch(() => setError('Cannot connect to the server. Check the connection and retry.'));
  };
  useEffect(() => {
    boot();
    const expired = () => loaded({ user: null, csrf_token: '', setup_required: false });
    window.addEventListener('innovista:session-expired', expired);
    return () => window.removeEventListener('innovista:session-expired', expired);
  }, []);
  useEffect(() => {
    const sync = () => {
      const capture = window.location.hash === captureHash;
      if (!capture) claimed.current = null;
      setCapturing(capture);
      setPasswordToken(linkToken());
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  // An emailed link opens this form whether or not someone is already signed in here.
  if (passwordToken)
    return (
      <SetPassword
        token={passwordToken}
        onDone={(s) => {
          setPasswordToken('');
          loaded(s);
        }}
      />
    );
  if (error)
    return (
      <div className="boot">
        <Brand />
        <Alert>{error}</Alert>
        <TipButton tip="Try connecting to the workspace again." className="button" onClick={boot}>
          Retry connection
        </TipButton>
      </div>
    );
  if (!session)
    return (
      <div className="boot">
        <Brand />
        <Spinner text="Opening your research workspace" />
      </div>
    );
  if (!session.user && setup && session.setup_required)
    return <InitialManager token={setup} onReady={(result)=>{setSetup(undefined);loaded(result);}} />;
  if (!session.user) return <Login onLogin={loaded} />;
  return (
    <GuideContext.Provider value={{ mode: session.guide_mode ?? 'off', setEnabled }}>
      {capturing ? (
        <ExtensionCapture claim={claim} user={session.user} viewAs={session.view_as} />
      ) : (
        <App
          user={session.user}
          guideVersion={getGuideVersion}
          onGuideMode={onGuideMode}
          initialViewAs={session.view_as ?? null}
          onLogout={async () => {
            await api('/auth/logout', { method: 'POST' });
            loaded({ user: null, csrf_token: '', setup_required: false, view_as: null });
          }}
        />
      )}
    </GuideContext.Provider>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </StrictMode>,
);
