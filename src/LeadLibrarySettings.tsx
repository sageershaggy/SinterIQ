import { useEffect, useState } from 'react';
import { Library, RefreshCw, Trash2 } from 'lucide-react';
import type { LibrarySettings } from '../shared/lead-library';
import { api, json } from './api';
import { ActionWithTip, Alert, PageHelp, Spinner } from './ui';
import './LeadLibrarySettings.css';

const path = '/lead-library/settings';

export function LeadLibrarySettings({ readOnly }: { readOnly: boolean }) {
  const [data, setData] = useState<LibrarySettings>();
  const [folder, setFolder] = useState('');
  const [key, setKey] = useState('');
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api<LibrarySettings>(path)
      .then((result) => {
        if (!active) return;
        setData(result);
        setFolder(result.drive_folder_id);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);

  async function update(method: 'PUT' | 'POST' | 'DELETE') {
    if (
      method === 'DELETE' &&
      !window.confirm(
        'Remove the Lead Library connection, saved key and catalog? Files in Google Drive will stay in place.',
      )
    )
      return;
    setBusy(true);
    setError('');
    setKey('');
    try {
      const result = await api<LibrarySettings>(
        method === 'POST' ? '/lead-library/refresh' : path,
        {
          method,
          body: method === 'PUT' ? json({ folder, key: key || undefined }) : undefined,
        },
      );
      setData(result);
      setFolder(result.drive_folder_id);
      setReplace(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the Lead Library.');
    } finally {
      setBusy(false);
    }
  }

  const summary = data?.summary;
  return (
    <section
      id="settings-lead-library"
      className="panel library-settings"
      aria-labelledby="library-heading"
    >
      <div className="section-title">
        <h2 id="library-heading">
          <Library size={19} />
          Lead Library
        </h2>
      </div>
      <PageHelp id="settings:lead-library" role="admin" compact />
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner text="Loading Lead Library…" />}
      {data && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void update('PUT');
            }}
          >
            {data.connected && (
              <div className="library-actions">
                <strong>Key saved for {data.service_account_email}</strong>
                {!readOnly &&
                  (replace ? (
                    <ActionWithTip id="settings.library_cancel">
                      <button
                        className="button secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setKey('');
                          setReplace(false);
                        }}
                      >
                        Cancel
                      </button>
                    </ActionWithTip>
                  ) : (
                    <ActionWithTip id="settings.library_replace">
                      <button
                        className="button secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => setReplace(true)}
                      >
                        Replace
                      </button>
                    </ActionWithTip>
                  ))}
              </div>
            )}
            {!readOnly && (!data.connected || replace) && (
              <label>
                Service account key
                <textarea
                  required
                  autoComplete="off"
                  spellCheck={false}
                  rows={4}
                  maxLength={32768}
                  value={key}
                  disabled={busy}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder="Paste the Google service account JSON key"
                />
              </label>
            )}
            <label>
              Google Drive folder ID or URL
              <input
                required
                value={folder}
                maxLength={2048}
                onChange={(e) => setFolder(e.target.value)}
                disabled={busy || readOnly}
                placeholder="https://drive.google.com/drive/folders/…"
              />
            </label>
            {!readOnly && (
              <div className="library-actions">
                <ActionWithTip id="settings.library_save">
                  <button className="button primary" disabled={busy} type="submit">
                    {data.connected ? 'Save' : 'Connect'}
                  </button>
                </ActionWithTip>
                {data.connected && (
                  <>
                    <ActionWithTip id="settings.library_refresh">
                      <button
                        className="button secondary"
                        type="button"
                        disabled={busy || replace || folder !== data.drive_folder_id}
                        onClick={() => void update('POST')}
                      >
                        <RefreshCw size={15} />
                        Refresh
                      </button>
                    </ActionWithTip>
                    <ActionWithTip id="settings.library_remove">
                      <button
                        className="button danger"
                        type="button"
                        disabled={busy}
                        onClick={() => void update('DELETE')}
                      >
                        <Trash2 size={15} />
                        Remove
                      </button>
                    </ActionWithTip>
                  </>
                )}
                {busy && <Spinner text="Updating…" />}
              </div>
            )}
          </form>
          {data.last_error && (
            <Alert>
              {data.last_error}{' '}
              {data.last_refresh_at && 'The catalog below is from the last successful refresh.'}
            </Alert>
          )}
          {data.connected && (
            <p className="muted">
              Last refreshed{' '}
              {data.last_refresh_at ? new Date(data.last_refresh_at).toLocaleString() : '— never'}
            </p>
          )}
          {data.last_refresh_at && summary && (
            <>
              <h3>Catalog</h3>
              <p>
                <strong>{summary.files.toLocaleString()}</strong> files ·{' '}
                <strong>{summary.total_rows.toLocaleString()}</strong> total companies
              </p>
              <p className="muted">
                A company listed under several services counts once for each listing.
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Service</th>
                      <th>Rows</th>
                      <th>Countries</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.services.map((s) => (
                      <tr key={s.service}>
                        <td>{s.service}</td>
                        <td>{s.rows.toLocaleString()}</td>
                        <td>{s.countries.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {summary.warnings.length > 0 && (
                <div>
                  <h3>Warnings</h3>
                  <ul>
                    {summary.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
