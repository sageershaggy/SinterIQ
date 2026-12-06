import { useEffect, useState, type FormEvent } from 'react';
import { Radio } from 'lucide-react';
import { signalSources, type Signal } from '../shared/signals';
import type { Project } from '../shared/types';
import { api, date, json, label, safeHref } from './api';
import { leadLink } from './navigation';
import { Alert, NewBadge, Spinner } from './ui';
import { SignalSources } from './SignalSources';
import './Signals.css';

export default function Signals({ project, admin }: { project: Project; admin: boolean }) {
  const base = `/projects/${project.id}/signals`;
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [sourcesAvailable, setSourcesAvailable] = useState(false);
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setSignals(null);
    setLoadError('');
    const query = new URLSearchParams({ status, source, category });
    api<{ signals: Signal[]; source_queries?: boolean }>(`${base}?${query}`)
      .then((result) => {
        if (!active) return;
        setSignals(result.signals);
        setSourcesAvailable(result.source_queries === true);
      })
      .catch((e: Error) => {
        if (active) setLoadError(e.message);
      });
    return () => {
      active = false;
    };
  }, [base, status, source, category, refresh]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setRefresh((current) => current + 1);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void act(async () => {
      const result = await api<{ duplicate?: boolean }>(base, { method: 'POST', body: json(body) });
      form.reset();
      setNotice(result.duplicate ? 'This post is already in Signals.' : 'Post saved.');
    });
  }

  function accept(signal: Signal, qualify: boolean) {
    void act(async () => {
      const { lead_id } = await api<{ lead_id: number }>(`${base}/${signal.id}/accept`, {
        method: 'POST',
      });
      setNotice('Signal accepted.');
      if (qualify) {
        await api(`/projects/${project.id}/leads/${lead_id}/qualify`, {
          method: 'POST',
          body: json({}),
        });
        window.location.hash = leadLink(project.id, lead_id);
      }
    });
  }

  return (
    <div className="signals-layout">
      <section className="panel">
        <div className="section-title">
          <h2>
            Add a post <NewBadge feature="signals" />
          </h2>
        </div>
        <form className="signals-form" onSubmit={add}>
          <label>
            Post address
            <input name="url" type="url" required />
          </label>
          <label>
            Title
            <input name="title" required maxLength={300} />
          </label>
          <label>
            Post text
            <textarea name="text" rows={5} required maxLength={20000} />
          </label>
          <div>
            <button className="button primary" disabled={busy}>
              Save post
            </button>
          </div>
        </form>
      </section>
      {notice && <p role="status">{notice}</p>}
      {error && <Alert>{error}</Alert>}
      <section className="panel">
        <div className="signals-filters">
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {['NEW', 'ACCEPTED', 'DISMISSED'].map((value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Source
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">All sources</option>
              {signalSources.map((value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Service category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {project.rubric.categories?.map(({ name }) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        </div>
        {loadError ? (
          <Alert>{loadError}</Alert>
        ) : !signals ? (
          <Spinner />
        ) : signals.length === 0 ? (
          <p className="muted">No signals match these filters.</p>
        ) : (
          <ul className="signals-list">
            {signals.map((signal) => (
              <li key={signal.id}>
                <div>
                  <p className="signals-source">
                    <Radio size={15} aria-hidden="true" /> {label(signal.source)} ·{' '}
                    {label(signal.status)}
                  </p>
                  <h3>
                    <a href={safeHref(signal.url)} target="_blank" rel="noreferrer">
                      {signal.title}
                    </a>
                  </h3>
                  <p>
                    {[
                      signal.company_name,
                      signal.matched_category,
                      signal.posted_at && date(signal.posted_at),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {signal.quote && <blockquote>{signal.quote}</blockquote>}
                </div>
                <div className="signals-actions">
                  {signal.status === 'NEW' && (
                    <>
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() => accept(signal, false)}
                      >
                        Accept
                      </button>
                      <button
                        className="button primary"
                        disabled={busy}
                        onClick={() => accept(signal, true)}
                      >
                        Accept and qualify
                      </button>
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await api(`${base}/${signal.id}/dismiss`, { method: 'POST' });
                            setNotice('Signal dismissed.');
                          })
                        }
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                  {signal.lead_id && <a href={leadLink(project.id, signal.lead_id)}>Open lead</a>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {admin && sourcesAvailable && <SignalSources base={`${base}/queries`} />}
    </div>
  );
}
