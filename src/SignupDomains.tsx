import { useEffect, useState } from 'react';
import { Globe, Pencil, Plus, Trash2 } from 'lucide-react';
import type { SignupDomain } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Spinner } from './ui';

/** Email domains whose owners may create their own account. */
export function SignupDomains({ notify }: { notify: (message: string) => void }) {
  const [rows, setRows] = useState<SignupDomain[] | null>(null),
    [draft, setDraft] = useState(''),
    [editing, setEditing] = useState(''),
    [value, setValue] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const load = () =>
    api<SignupDomain[]>('/settings/signup-domains').then(setRows, (e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await action();
      await load();
      notify(message);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const url = (domain: string) => '/settings/signup-domains/' + encodeURIComponent(domain);
  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          <Globe size={20} />
          Sign-up domains
        </h2>
      </div>
      <p className="muted">
        People with an email address on one of these domains can create their own account. Removing a
        domain stops new sign-ups only. Existing accounts keep working.
      </p>
      {error && <Alert>{error}</Alert>}
      {!rows ? (
        !error && <Spinner text="Loading sign-up domains…" />
      ) : (
        <>
          <ul className="plain-list">
            {rows.map((row) => (
              <li key={row.domain} className="form-actions">
                {editing === row.domain ? (
                  <form
                    className="form-actions"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const ok = await run(
                        () => api(url(row.domain), { method: 'PUT', body: json({ domain: value }) }),
                        'Sign-up domain updated.',
                      );
                      if (ok) setEditing('');
                    }}
                  >
                    <input
                      aria-label={'New name for ' + row.domain}
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      maxLength={253}
                    />
                    <ActionWithTip id="settings.signup_domains_save">
                      <button className="button" disabled={busy || !value.trim()}>
                        Save
                      </button>
                    </ActionWithTip>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setEditing('')}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <strong>{row.domain}</strong>
                    <small className="muted">added by {row.added_by}</small>
                    <button
                      type="button"
                      className="button secondary"
                      aria-label={'Edit ' + row.domain}
                      disabled={busy}
                      onClick={() => {
                        setEditing(row.domain);
                        setValue(row.domain);
                      }}
                    >
                      <Pencil size={16} />
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      aria-label={'Remove ' + row.domain}
                      disabled={busy}
                      onClick={() =>
                        run(
                          () => api(url(row.domain), { method: 'DELETE' }),
                          'Sign-up domain removed.',
                        )
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </>
                )}
              </li>
            ))}
            {!rows.length && <li className="muted">No domains. Nobody can sign up.</li>}
          </ul>
          <form
            className="form-actions"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await run(
                () => api('/settings/signup-domains', { method: 'POST', body: json({ domain: draft }) }),
                'Sign-up domain added.',
              );
              if (ok) setDraft('');
            }}
          >
            <input
              aria-label="Domain to allow"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={253}
              placeholder="example.com"
            />
            <ActionWithTip id="settings.signup_domains_save">
              <button className="button" disabled={busy || !draft.trim()}>
                <Plus size={16} />
                Add domain
              </button>
            </ActionWithTip>
          </form>
        </>
      )}
    </section>
  );
}
