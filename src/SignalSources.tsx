import { useEffect, useState, type FormEvent } from 'react';
import { Play, Sparkles } from 'lucide-react';
import {
  defaultUpworkFilters,
  upworkExperienceLevels,
  upworkIntervalLabels,
  upworkIntervals,
  upworkJobTypes,
  type UpworkExperienceLevel,
  type UpworkFilters,
  type UpworkJobType,
  type UpworkPullIntervalMinutes,
} from '../shared/upwork';
import { api, date, json, label } from './api';
import { Alert, NewBadge, Spinner } from './ui';

const connectors = ['hn', 'greenhouse', 'lever', 'ashby', 'web', 'upwork'] as const;
const needsBoard = (source: string) =>
  source === 'greenhouse' || source === 'lever' || source === 'ashby';

interface SourceQuery {
  id: number;
  source: (typeof connectors)[number];
  query: string;
  board_token: string | null;
  enabled: boolean;
  interval_minutes?: UpworkPullIntervalMinutes;
  filters?: UpworkFilters;
  last_run_at: string | null;
  last_error: string | null;
}

function numOrNull(raw: FormDataEntryValue | null): number | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

function summarizeUpwork(query: SourceQuery): string {
  const parts: string[] = [];
  if (query.interval_minutes) parts.push(upworkIntervalLabels[query.interval_minutes]);
  const f = query.filters;
  if (f) {
    if (f.job_type !== 'ANY') parts.push(f.job_type === 'FIXED' ? 'Fixed price' : 'Hourly');
    if (f.min_budget) parts.push(`Min $${f.min_budget.toLocaleString()}`);
    if (f.min_hourly_rate) parts.push(`Min $${f.min_hourly_rate}/hr`);
    if (f.payment_verified_only) parts.push('Verified payment');
    if (f.min_client_spend) parts.push(`Spend $${f.min_client_spend.toLocaleString()}+`);
    if (f.experience_level !== 'ANY') parts.push(label(f.experience_level));
  }
  return parts.join(' · ');
}

export function SignalSources({
  base,
  categories = [],
  upworkConnected = false,
  onSignalsChanged,
}: {
  base: string;
  categories?: string[];
  upworkConnected?: boolean;
  onSignalsChanged?: () => void;
}) {
  const [queries, setQueries] = useState<SourceQuery[] | null>(null);
  const [source, setSource] = useState<SourceQuery['source']>('upwork');
  const [queryText, setQueryText] = useState('');
  const [editing, setEditing] = useState<SourceQuery>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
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

  async function write(path: string, options: RequestInit, successText?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<Record<string, unknown>>(path, options);
      setRefresh((current) => current + 1);
      if (successText) setNotice(successText);
      return result;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const payload: Record<string, unknown> = {
      source,
      query: queryText.trim(),
      board_token: needsBoard(source) ? String(fields.get('board_token') || '') : '',
    };
    if (source === 'upwork') {
      payload.interval_minutes = Number(fields.get('interval_minutes') || 30);
      payload.filters = {
        job_type: String(fields.get('job_type') || 'ANY') as UpworkJobType,
        min_budget: numOrNull(fields.get('min_budget')),
        min_hourly_rate: numOrNull(fields.get('min_hourly_rate')),
        payment_verified_only: fields.get('payment_verified_only') === 'on',
        min_client_spend: numOrNull(fields.get('min_client_spend')),
        experience_level: String(fields.get('experience_level') || 'ANY') as UpworkExperienceLevel,
        max_results: Math.max(5, Math.min(25, Number(fields.get('max_results') || 15))),
      };
    }
    void write(
      editing ? `${base}/${editing.id}` : base,
      {
        method: editing ? 'PATCH' : 'POST',
        body: json(payload),
      },
      editing ? 'Source updated.' : 'Source added.',
    ).then((saved) => {
      if (saved) {
        form.reset();
        setEditing(undefined);
        setQueryText('');
      }
    });
  }

  async function syncFromServices() {
    const syncPath = base.replace(/\/queries$/, '/upwork/sync-services');
    const result = await write(syncPath, { method: 'POST', body: json({}) });
    if (result) {
      const created = Number(result.created || 0);
      setNotice(
        created > 0
          ? `Added ${created} Upwork search ${created === 1 ? 'query' : 'queries'} from your published service categories.`
          : 'All published service categories already have Upwork search queries.',
      );
    }
  }

  async function runNow(query: SourceQuery) {
    const result = await write(`${base}/${query.id}/run`, { method: 'POST', body: json({}) });
    if (result) {
      const created = Number(result.created || 0);
      setNotice(
        created > 0
          ? `Pulled ${created} new ${created === 1 ? 'signal' : 'signals'} from ${label(query.source)}.`
          : `Checked ${label(query.source)} — no new matching posts found.`,
      );
      onSignalsChanged?.();
    }
  }

  const editFilters = editing?.filters ?? defaultUpworkFilters;
  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          Sources <NewBadge feature="signal-sources" />
        </h2>
        {categories.length > 0 && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void syncFromServices()}
            title="Create an Upwork job search query for every published Service category in this project"
          >
            <Sparkles size={15} />
            Sync Upwork queries from services ({categories.length})
          </button>
        )}
      </div>
      {source === 'upwork' && !upworkConnected && (
        <p className="muted">
          Upwork is not connected yet. Save your Upwork Developer API credentials and authorize
          OAuth 2.0 in <a href="#settings">Workspace settings</a> so these queries can pull jobs
          automatically.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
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
                {value === 'upwork' ? 'Upwork (GraphQL API)' : label(value)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {source === 'web'
            ? 'Published service category'
            : source === 'upwork'
              ? 'Service / Upwork search keywords'
              : 'Search terms'}
          <input
            name="query"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            required={!needsBoard(source)}
            maxLength={120}
            placeholder={
              source === 'upwork' ? 'e.g. AI automation, React web app, marketing' : undefined
            }
          />
        </label>
        {source === 'upwork' && categories.length > 0 && (
          <div className="signals-chips" aria-label="Quick-fill from published services">
            <span className="muted">Published services:</span>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                className="signal-chip"
                onClick={() => setQueryText(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        )}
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
        {source === 'upwork' && (
          <div className="upwork-filters-grid">
            <label>
              Polling interval
              <select
                name="interval_minutes"
                defaultValue={String(editing?.interval_minutes ?? 30)}
              >
                {upworkIntervals.map((mins) => (
                  <option key={mins} value={mins}>
                    {upworkIntervalLabels[mins]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Job type
              <select name="job_type" defaultValue={editFilters.job_type}>
                {upworkJobTypes.map((jt) => (
                  <option key={jt} value={jt}>
                    {jt === 'ANY' ? 'Any job type' : jt === 'FIXED' ? 'Fixed price' : 'Hourly'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Experience level
              <select name="experience_level" defaultValue={editFilters.experience_level}>
                {upworkExperienceLevels.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl === 'ANY' ? 'Any experience level' : label(lvl)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Min fixed budget ($)
              <input
                name="min_budget"
                type="number"
                min={0}
                step={50}
                defaultValue={editFilters.min_budget ?? ''}
                placeholder="Any"
              />
            </label>
            <label>
              Min hourly rate ($/hr)
              <input
                name="min_hourly_rate"
                type="number"
                min={0}
                step={5}
                defaultValue={editFilters.min_hourly_rate ?? ''}
                placeholder="Any"
              />
            </label>
            <label>
              Min client spend ($)
              <input
                name="min_client_spend"
                type="number"
                min={0}
                step={500}
                defaultValue={editFilters.min_client_spend ?? ''}
                placeholder="Any"
              />
            </label>
            <label>
              Max jobs per pull
              <input
                name="max_results"
                type="number"
                min={5}
                max={25}
                defaultValue={editFilters.max_results}
              />
            </label>
            <label className="upwork-checkbox">
              <input
                type="checkbox"
                name="payment_verified_only"
                defaultChecked={editFilters.payment_verified_only}
              />
              <span>Payment-verified clients only</span>
            </label>
          </div>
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
                setSource('upwork');
                setQueryText('');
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
                {query.source === 'upwork' ? 'Upwork' : label(query.source)} ·{' '}
                {query.query || query.board_token}
              </h3>
              <p>
                {query.enabled ? 'Enabled' : 'Paused'} ·{' '}
                {query.last_run_at ? `Last run ${date(query.last_run_at)}` : 'No runs yet'}
                {query.source === 'upwork' ? ` · ${summarizeUpwork(query)}` : ''}
              </p>
              {query.last_error && <Alert>{query.last_error}</Alert>}
            </div>
            <div className="signals-actions">
              <button
                className="button"
                disabled={busy}
                onClick={() => void runNow(query)}
                title="Pull matching posts right now"
              >
                <Play size={14} />
                Pull now
              </button>
              <button
                className="button"
                disabled={busy}
                onClick={() => {
                  setEditing(query);
                  setSource(query.source);
                  setQueryText(query.query);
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
                        setSource('upwork');
                        setQueryText('');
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
