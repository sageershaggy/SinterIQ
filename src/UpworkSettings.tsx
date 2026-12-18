import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Briefcase,
  CheckCircle2,
  Copy,
  ExternalLink,
  RefreshCw,
  Save,
  Unplug,
  XCircle,
} from 'lucide-react';
import {
  upworkIntervalLabels,
  upworkIntervals,
  type UpworkPullIntervalMinutes,
  type UpworkSettings as Settings,
} from '../shared/upwork';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, NewBadge, Spinner } from './ui';
import './AiProviderSettings.css';

const notACredential = {
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

export function UpworkSettings({ notify }: { notify: (message: string) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [interval, setIntervalMinutes] = useState<UpworkPullIntervalMinutes>(30);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<Settings>('/settings/upwork')
      .then((data) => {
        if (!cancelled) {
          setSettings(data);
          setIntervalMinutes(data.default_interval_minutes);
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy('save');
    setError('');
    try {
      const payload: Record<string, unknown> = { default_interval_minutes: interval };
      if (clientId.trim()) payload.client_id = clientId.trim();
      if (clientSecret.trim()) payload.client_secret = clientSecret.trim();
      if (accessToken.trim()) payload.access_token = accessToken.trim();
      if (refreshToken.trim()) payload.refresh_token = refreshToken.trim();
      const saved = await api<Settings>('/settings/upwork', {
        method: 'PUT',
        body: json(payload),
      });
      setSettings(saved);
      setClientId('');
      setClientSecret('');
      setAccessToken('');
      setRefreshToken('');
      notify('Upwork integration settings saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function startOauth() {
    setBusy('oauth');
    setError('');
    try {
      const { authorize_url } = await api<{ authorize_url: string }>(
        '/settings/upwork/oauth/start',
        { method: 'POST', body: json({}) },
      );
      window.location.assign(authorize_url);
    } catch (err) {
      setError((err as Error).message);
      setBusy('');
    }
  }

  async function testConnection() {
    setBusy('test');
    setError('');
    try {
      const next = await api<Settings>('/settings/upwork/test', { method: 'POST', body: json({}) });
      setSettings(next);
      notify('Upwork GraphQL API responded — automated job search is ready.');
    } catch (err) {
      setError((err as Error).message);
      setSettings(await api<Settings>('/settings/upwork').catch(() => settings));
    } finally {
      setBusy('');
    }
  }

  async function disconnect(clearAll: boolean) {
    setBusy(clearAll ? 'clear' : 'disconnect');
    setError('');
    try {
      const next = await api<Settings>('/settings/upwork', {
        method: 'PUT',
        body: json(clearAll ? { clear_credentials: true } : { disconnect: true }),
      });
      setSettings(next);
      notify(clearAll ? 'Upwork credentials removed.' : 'Upwork OAuth disconnected.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  function copyCallback() {
    if (!settings?.callback_url) return;
    void navigator.clipboard
      ?.writeText(settings.callback_url)
      .then(() => notify('OAuth callback URL copied.'));
  }

  const status = settings?.status;
  return (
    <section className="panel ai-provider">
      <div className="section-title">
        <h2>
          <Briefcase size={20} />
          Upwork automated job search <NewBadge feature="upwork-integration" />
        </h2>
        {settings && (
          <Badge
            value={
              !settings.has_credentials && !settings.connected
                ? 'draft'
                : settings.connected && status?.ok !== false
                  ? 'ready'
                  : status?.ok === false
                    ? 'blocked'
                    : 'draft'
            }
          >
            {settings.connected
              ? status?.ok === false
                ? 'Connection failed'
                : 'Connected'
              : settings.has_credentials
                ? 'Ready to authorize'
                : 'Not set up'}
          </Badge>
        )}
      </div>
      <p className="muted">
        Connect your approved Upwork Developer OAuth 2.0 application (read-only{' '}
        <code>Read marketplace Job Postings</code> scope) so projects can automatically pull Upwork
        jobs matching your published Service categories into <strong>Signals</strong>. Credentials
        are encrypted at rest and never leave the server.
      </p>
      {error && <Alert>{error}</Alert>}
      {!settings && !error && <Spinner />}
      {settings && (
        <>
          <div className="provider-status">
            {status ? (
              status.ok ? (
                <CheckCircle2 size={16} />
              ) : (
                <XCircle size={16} />
              )
            ) : null}
            <span>
              {settings.has_credentials
                ? `Client ID ${settings.client_id_preview} saved${settings.connected ? ' · OAuth connected' : ' · Not yet authorized'}`
                : settings.connected
                  ? 'Access token configured'
                  : 'No Upwork API credentials saved yet.'}
              {status ? ` — ${status.message}` : ''}
            </span>
          </div>

          <div className="field" style={{ marginBottom: '0.75rem' }}>
            <label>
              OAuth 2.0 Redirect / Callback URL (use this in your Upwork Developer Portal app)
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                <input type="text" readOnly value={settings.callback_url} />
                <TipButton
                  tip="Copy this value to the clipboard."
                  type="button"
                  className="button"
                  onClick={copyCallback}
                  title="Copy callback URL"
                >
                  <Copy size={15} />
                  Copy
                </TipButton>
              </div>
            </label>
          </div>

          <form onSubmit={save} className="stack">
            <label>
              Upwork Client ID (API Key)
              <input
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder={
                  settings.has_credentials
                    ? `Saved (${settings.client_id_preview}) — enter to replace`
                    : 'Paste Upwork Client ID'
                }
                autoComplete="off"
                {...notACredential}
              />
            </label>
            <label>
              Upwork Client Secret
              <input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={
                  settings.has_client_secret
                    ? 'Saved (encrypted) — enter to replace'
                    : 'Paste Upwork Client Secret'
                }
                autoComplete="new-password"
                {...notACredential}
              />
            </label>
            <label>
              Default Upwork polling interval
              <select
                value={interval}
                onChange={(e) =>
                  setIntervalMinutes(Number(e.target.value) as UpworkPullIntervalMinutes)
                }
              >
                {upworkIntervals.map((mins) => (
                  <option key={mins} value={mins}>
                    {upworkIntervalLabels[mins]}
                  </option>
                ))}
              </select>
            </label>

            <div>
              <TipButton
                tip="Show or hide manual authorization options."
                type="button"
                className="button"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? 'Hide manual OAuth token fields' : 'Advanced: paste OAuth token'}
              </TipButton>
            </div>

            {showAdvanced && (
              <>
                <label>
                  OAuth Access Token (optional manual setup)
                  <input
                    type="password"
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    placeholder={
                      settings.connected ? 'Connected — enter to replace' : 'Paste access token'
                    }
                    autoComplete="new-password"
                    {...notACredential}
                  />
                </label>
                <label>
                  OAuth Refresh Token (optional)
                  <input
                    type="password"
                    value={refreshToken}
                    onChange={(e) => setRefreshToken(e.target.value)}
                    placeholder={
                      settings.has_refresh_token
                        ? 'Saved — enter to replace'
                        : 'Paste refresh token'
                    }
                    autoComplete="new-password"
                    {...notACredential}
                  />
                </label>
              </>
            )}

            <div className="form-actions">
              <ActionWithTip id="settings.discovery_save">
                <button className="button primary" disabled={Boolean(busy)}>
                  <Save size={15} />
                  {busy === 'save' ? 'Saving…' : 'Save settings'}
                </button>
              </ActionWithTip>
              <ActionWithTip id="settings.discovery_save">
                <button
                  type="button"
                  className="button"
                  disabled={Boolean(busy) || !settings.has_credentials}
                  onClick={startOauth}
                >
                  <ExternalLink size={15} />
                  {busy === 'oauth'
                    ? 'Redirecting…'
                    : settings.connected
                      ? 'Reconnect Upwork (OAuth)'
                      : 'Connect with Upwork (OAuth)'}
                </button>
              </ActionWithTip>
              <ActionWithTip id="settings.discovery_save">
                <button
                  type="button"
                  className="button"
                  disabled={Boolean(busy) || !settings.connected}
                  onClick={testConnection}
                >
                  <RefreshCw size={15} />
                  {busy === 'test' ? 'Testing…' : 'Test connection'}
                </button>
              </ActionWithTip>
              {settings.connected && (
                <ActionWithTip id="settings.discovery_save">
                  <button
                    type="button"
                    className="button"
                    disabled={Boolean(busy)}
                    onClick={() => void disconnect(false)}
                  >
                    <Unplug size={15} />
                    Disconnect
                  </button>
                </ActionWithTip>
              )}
              {(settings.has_credentials || settings.connected) && (
                <ActionWithTip id="settings.discovery_save">
                  <button
                    type="button"
                    className="button"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      if (window.confirm('Remove saved Upwork API credentials and OAuth tokens?'))
                        void disconnect(true);
                    }}
                  >
                    Remove credentials
                  </button>
                </ActionWithTip>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  );
}
