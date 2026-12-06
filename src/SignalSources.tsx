import { useEffect, useState, type FormEvent } from 'react';
import { api, date, json, label } from './api';
import { Alert, NewBadge, Spinner } from './ui';

const connectors = ['hn', 'greenhouse', 'lever', 'ashby', 'web'] as const;
const needsBoard = (source: string) => source !== 'hn' && source !== 'web';
interface SourceQuery {
  id: number;
  source: (typeof connectors)[number];
  query: string;
  board_token: string | null;
  enabled: boolean;
  last_run_at: string | null;
  last_error: string | null;
}

export function SignalSources({ base }: { base: string }) {
  const [queries, setQueries] = useState<SourceQuery[] | null>(null);
  const [source, setSource] = useState<SourceQuery['source']>('hn');
  const [editing, setEditing] = useState<SourceQuery>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    api<{ queries: SourceQuery[] }>(base)
      .then(({ queries }) => {
        if (active) setQueries(queries);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [base, refresh]);

  async function write(path: string, options: RequestInit) {
    setBusy(true);
    setError('');
    try {
      await api(path, options);
      setRefresh((current) => current + 1);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void write(editing ? `${base}/${editing.id}` : base, {
      method: editing ? 'PATCH' : 'POST',
      body: json({
        source,
        query: fields.get('query'),
        board_token: fields.get('board_token') || '',
      }),
    }).then((saved) => {
      if (saved) {
        form.reset();
        setEditing(undefined);
        setSource('hn');
      }
    });
  }

  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          Sources <NewBadge feature="signal-sources" />
        </h2>
      </div>
      {error && <Alert>{error}</Alert>}
      {!queries && !error && <Spinner />}
      <form key={editing?.id ?? 'new'} className="signals-form" onSubmit={submit}>
        <label>
          Source
          <select
            value={source}
            onChange={(e) => setSource(e.target.value as SourceQuery['source'])}
          >
            {connectors.map((value) => (
              <option key={value} value={value}>
                {label(value)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {source === 'web' ? 'Published service category' : 'Search terms'}
          <input
            name="query"
            defaultValue={editing?.query}
            required={!needsBoard(source)}
            maxLength={120}
          />
        </label>
        {needsBoard(source) && (
          <label>
            Board token
            <input
              name="board_token"
              defaultValue={editing?.board_token ?? ''}
              required
              maxLength={100}
            />
          </label>
        )}
        <div className="signals-actions">
          <button className="button primary" disabled={busy}>
            {editing ? 'Save source' : 'Add source'}
          </button>
          {editing && (
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(undefined);
                setSource('hn');
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
      <ul className="signals-list">
        {queries?.map((query) => (
          <li key={query.id}>
            <div>
              <h3>
                {label(query.source)} · {query.query || query.board_token}
              </h3>
              <p>
                {query.enabled ? 'Enabled' : 'Paused'} ·{' '}
                {query.last_run_at ? `Last run ${date(query.last_run_at)}` : 'No runs yet'}
              </p>
              {query.last_error && <Alert>{query.last_error}</Alert>}
            </div>
            <div className="signals-actions">
              <button
                className="button"
                disabled={busy}
                onClick={() => {
                  setEditing(query);
                  setSource(query.source);
                }}
              >
                Edit
              </button>
              <button
                className="button"
                disabled={busy}
                onClick={() =>
                  void write(`${base}/${query.id}`, {
                    method: 'PATCH',
                    body: json({ enabled: !query.enabled }),
                  })
                }
              >
                {query.enabled ? 'Pause' : 'Enable'}
              </button>
              <button
                className="button"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      `Remove the ${label(query.source)} source for “${query.query || query.board_token}”?`,
                    )
                  )
                    void write(`${base}/${query.id}`, { method: 'DELETE' }).then((removed) => {
                      if (removed && editing?.id === query.id) {
                        setEditing(undefined);
                        setSource('hn');
                      }
                    });
                }}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
