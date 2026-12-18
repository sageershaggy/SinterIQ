import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, MapPin, RefreshCw, Save, XCircle } from 'lucide-react';
import { cleanKey } from '../shared/ai-providers';
import type { GooglePlacesSettings as Settings } from '../shared/discovery';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, Spinner } from './ui';
import './AiProviderSettings.css';

const notACredential = {
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

const sources: Record<Settings['source'], string> = {
  saved: 'Saved here, encrypted.',
  environment: 'From GOOGLE_PLACES_API_KEY on the server.',
  none: 'No Google Places API key yet.',
};

/**
 * Settings -> Local business discovery (Google Places API (New)).
 * Administrator-only key saved encrypted at rest, never returned to the browser.
 */
export function GooglePlacesSettings({ notify }: { notify: (message: string) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<Settings>('/settings/google-places')
      .then((data) => {
        if (!cancelled) setSettings(data);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function check() {
    setBusy('check');
    setError('');
    try {
      const checked = await api<Settings>('/settings/google-places/test', {
        method: 'POST',
        body: json({}),
      });
      setSettings(checked);
      if (checked.status?.ok) notify('Google Places API connected.');
    } catch (e) {
      setError((e as Error).message);
      setSettings(await api<Settings>('/settings/google-places').catch(() => settings));
    } finally {
      setBusy('');
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy('save');
    setError('');
    try {
      const saved = await api<Settings>('/settings/google-places', {
        method: 'PUT',
        body: json({ api_key: cleanKey(key) }),
      });
      setSettings(saved);
      setKey('');
      notify('Google Places API key saved.');
      await check();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function clear() {
    setBusy('clear');
    setError('');
    try {
      setSettings(
        await api<Settings>('/settings/google-places', {
          method: 'PUT',
          body: json({ clear_api_key: true }),
        }),
      );
      notify('Google Places API key removed.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const status = settings?.status;
  const typed = cleanKey(key);

  return (
    <section className="panel ai-provider">
      <div className="section-title">
        <h2>
          <MapPin size={20} />
          Local business discovery (Google Places)
        </h2>
        {settings && (
          <Badge
            value={!settings.has_key ? 'draft' : status?.ok ? 'ready' : status ? 'blocked' : 'draft'}
          >
            {!settings.has_key
              ? 'Not set up'
              : status?.ok
                ? 'Connected'
                : status
                  ? 'Not connected'
                  : 'Not checked yet'}
          </Badge>
        )}
      </div>
      <p className="muted">
        Optional Google Places API (New) key enabling “Discover companies” in Lead Research to find
        local businesses with missing or weak websites. Sent only to{' '}
        <code>places.googleapis.com</code>.
      </p>
      {error && <Alert>{error}</Alert>}
      {!settings ? (
        <Spinner text="Loading…" />
      ) : (
        <form className="form-stack" onSubmit={save} autoComplete="off">
          <label>
            Google Places API key
            <input
              type="password"
              name="google-places-api-key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              maxLength={200}
              autoComplete="new-password"
              spellCheck={false}
              {...notACredential}
              placeholder={
                settings.has_key
                  ? 'Key ' + settings.key_preview + ' · paste a new key to replace it'
                  : 'AIza…'
              }
            />
            <span className="ai-key-note">
              {sources[settings.source]} Enable “Places API (New)” in Google Cloud Console.
            </span>
          </label>
          <div
            className={'ai-connection' + (status ? (status.ok ? ' is-ok' : ' is-error') : '')}
            aria-live="polite"
          >
            {busy === 'check' ? (
              <Spinner text="Checking Google Places…" />
            ) : status ? (
              <>
                {status.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                <span>
                  {status.ok ? status.message : 'Not connected: ' + status.message}
                  <small> · checked {new Date(status.checked_at).toLocaleString()}</small>
                </span>
              </>
            ) : (
              <span>
                {settings.has_key
                  ? 'Check the key to confirm Places API (New) answers.'
                  : 'Paste a Google Places API key to turn on local business discovery.'}
              </span>
            )}
          </div>
          <div className="form-actions">
            <ActionWithTip id="settings.discovery_save">
              <button className="button primary" disabled={!!busy || typed.length < 10}>
                {busy === 'save' ? (
                  <Spinner text="Saving…" />
                ) : (
                  <>
                    <Save size={16} />
                    Save and check
                  </>
                )}
              </button>
            </ActionWithTip>
            <ActionWithTip id="settings.discovery_save">
              <button
                type="button"
                className="button secondary"
                disabled={!!busy || !settings.has_key}
                onClick={() => void check()}
              >
                <RefreshCw size={16} />
                Check
              </button>
            </ActionWithTip>
            {settings.source === 'saved' && (
              <ActionWithTip id="settings.discovery_save">
                <button
                  type="button"
                  className="button secondary"
                  disabled={!!busy}
                  onClick={() => void clear()}
                >
                  Remove key
                </button>
              </ActionWithTip>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
