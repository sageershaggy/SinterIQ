import { TipButton } from './ui/InfoTip';
import { useViewAs } from './ViewAs';
import { useEffect, useState, type FormEvent } from 'react';
import { Play, Search, Sparkles } from 'lucide-react';
import {
  defaultUpworkFilters,
  nonUpworkIntervals,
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
import { ActionWithTip, Alert, Badge, DataTable, Menu, MenuItem, NewBadge, Spinner } from './ui';

const connectors = ['hn', 'greenhouse', 'lever', 'ashby', 'rss', 'web', 'upwork'] as const;
const needsBoard = (source: string) =>
  source === 'greenhouse' || source === 'lever' || source === 'ashby';

const rssPresets = [
  { label: 'Remotive', url: 'https://remotive.com/remote-jobs/feed' },
  { label: 'We Work Remotely', url: 'https://weworkremotely.com/remote-jobs.rss' },
  { label: 'HN Hiring RSS', url: 'https://hnrss.org/newest?q=hiring' },
];

interface SourceQuery {
  id: number;
  source: (typeof connectors)[number];
  query: string;
  board_token: string | null;
  feed_url?: string;
  enabled: boolean;
  interval_minutes?: UpworkPullIntervalMinutes;
  filters?: UpworkFilters;
  last_run_at: string | null;
  last_error: string | null;
}

interface DiscoveredBoard {
  lead_id: number;
  company_name: string;
  source: 'greenhouse' | 'lever' | 'ashby';
  board_token: string;
  already_configured: boolean;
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
    if (f.max_proposals) parts.push(`Max ${f.max_proposals} proposals`);
    if (f.experience_level !== 'ANY') parts.push(label(f.experience_level));
  }
  return parts.join(' · ');
}

function sourceDisplayLabel(source: SourceQuery['source']) {
  if (source === 'upwork') return 'Upwork';
  if (source === 'rss') return 'RSS / news feed';
  return label(source);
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
  const { readOnly, readOnlyTip } = useViewAs();
  const [queries, setQueries] = useState<SourceQuery[] | null>(null);
  const [source, setSource] = useState<SourceQuery['source']>('upwork');
  const [queryText, setQueryText] = useState('');
  const [feedUrl, setFeedUrl] = useState('');
  const [editing, setEditing] = useState<SourceQuery>();
  const [discoveredBoards, setDiscoveredBoards] = useState<DiscoveredBoard[] | null>(null);
  const [scannedCount, setScannedCount] = useState(0);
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
      feed_url: source === 'rss' ? feedUrl.trim() : '',
      interval_minutes: Number(fields.get('interval_minutes') || (source === 'upwork' ? 30 : 1440)),
    };
    if (source === 'upwork') {
      payload.filters = {
        job_type: String(fields.get('job_type') || 'ANY') as UpworkJobType,
        min_budget: numOrNull(fields.get('min_budget')),
        min_hourly_rate: numOrNull(fields.get('min_hourly_rate')),
        payment_verified_only: fields.get('payment_verified_only') === 'on',
        min_client_spend: numOrNull(fields.get('min_client_spend')),
        experience_level: String(fields.get('experience_level') || 'ANY') as UpworkExperienceLevel,
        max_results: Math.max(5, Math.min(25, Number(fields.get('max_results') || 15))),
        max_proposals: numOrNull(fields.get('max_proposals')),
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
        setFeedUrl('');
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

  async function discoverBoards() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const discoverPath = base.replace(/\/queries$/, '/discover-boards');
      const result = await api<{ boards: DiscoveredBoard[]; scanned: number }>(discoverPath, {
        method: 'POST',
        body: json({}),
      });
      setDiscoveredBoards(result.boards);
      setScannedCount(result.scanned);
      setNotice(
        result.boards.length
          ? `Found ${result.boards.length} careers board${result.boards.length === 1 ? '' : 's'} across ${result.scanned} project lead${result.scanned === 1 ? '' : 's'}.`
          : `Scanned ${result.scanned} project lead${result.scanned === 1 ? '' : 's'} — no public Greenhouse, Lever, or Ashby boards detected.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addDiscoveredBoard(board: DiscoveredBoard) {
    const saved = await write(
      base,
      {
        method: 'POST',
        body: json({
          source: board.source,
          board_token: board.board_token,
          query: '',
          interval_minutes: 360,
        }),
      },
      `Added ${label(board.source)} board for ${board.company_name}.`,
    );
    if (saved) {
      setDiscoveredBoards((prev) =>
        prev
          ? prev.map((b) =>
              b.source === board.source && b.board_token === board.board_token
                ? { ...b, already_configured: true }
                : b,
            )
          : null,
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
  const intervalChoices = source === 'upwork' ? upworkIntervals : nonUpworkIntervals;
  const defaultInterval =
    editing?.interval_minutes &&
    (intervalChoices as readonly number[]).includes(editing.interval_minutes)
      ? editing.interval_minutes
      : source === 'upwork'
        ? 30
        : 1440;

  return (
    <section className="panel" title={readOnly ? readOnlyTip : undefined}>
      <div className="section-title">
        <h2>
          Sources <NewBadge feature="signal-sources" />
        </h2>
        <div className="signals-actions">
          <ActionWithTip id="signals.run_source">
            <button
              type="button"
              className="button"
              disabled={readOnly || busy}
              onClick={() => void discoverBoards()}
              title={readOnly ? readOnlyTip : "Scan your project companies' websites for public job boards"}
            >
              <Search size={15} />
              Discover hiring boards from companies
            </button>
          </ActionWithTip>
          {categories.length > 0 && (
            <ActionWithTip id="signals.save_source">
              <button
                type="button"
                className="button"
                disabled={readOnly || busy}
                onClick={() => void syncFromServices()}
                title={readOnly ? readOnlyTip : "Create an Upwork job search query for every published Service category in this project"}
              >
                <Sparkles size={15} />
                Sync Upwork queries from services ({categories.length})
              </button>
            </ActionWithTip>
          )}
        </div>
      </div>
      {source === 'upwork' && !upworkConnected && (
        <p className="muted">
          Upwork is not connected yet. Ask a Manager to connect Upwork in{' '}
          <a href="#settings?section=upwork">Settings</a> so these queries can pull jobs automatically.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <Alert>{error}</Alert>}
      {discoveredBoards && discoveredBoards.length > 0 && (
        <div className="ats-discovered-box">
          <p className="muted">
            Discovered hiring boards ({discoveredBoards.length} found across {scannedCount}{' '}
            companies):
          </p>
          <ul className="ats-discovered-list">
            {discoveredBoards.map((board) => (
              <li key={`${board.source}:${board.board_token}`}>
                <span>
                  <strong>{board.company_name}</strong> · {label(board.source)} ({board.board_token}
                  )
                </span>
                <TipButton
                  tip="Add this job board as a source of buying signals."
                  type="button"
                  className="button"
                  disabled={readOnly || busy || board.already_configured}
                  onClick={() => void addDiscoveredBoard(board)}
                >
                  {board.already_configured ? 'Configured' : 'Add board'}
                </TipButton>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!queries && !error && <Spinner />}
      {!readOnly && <form key={`${editing?.id ?? 'new'}:${source}`} className="signals-form" onSubmit={submit}>
        <label>
          Source
          <select
            value={source}
            onChange={(e) => setSource(e.target.value as SourceQuery['source'])}
          >
            {connectors.map((value) => (
              <option key={value} value={value}>
                {sourceDisplayLabel(value)}
              </option>
            ))}
          </select>
        </label>
        {source === 'rss' && (
          <>
            <label>
              Feed URL (https://...)
              <input
                name="feed_url"
                type="url"
                value={feedUrl}
                onChange={(e) => setFeedUrl(e.target.value)}
                required
                maxLength={500}
                placeholder="https://weworkremotely.com/remote-jobs.rss"
              />
            </label>
            <div className="signals-chips" aria-label="Starter RSS feed presets">
              <span className="muted">Starter feeds:</span>
              {rssPresets.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="signal-chip"
                  onClick={() => setFeedUrl(preset.url)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </>
        )}
        <label>
          {source === 'web'
            ? 'Search query or service category'
            : source === 'upwork'
              ? 'Service / Upwork search keywords'
              : source === 'rss'
                ? 'Optional keyword filter'
                : 'Search terms'}
          <input
            name="query"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            required={!needsBoard(source) && source !== 'rss'}
            maxLength={120}
            placeholder={
              source === 'web'
                ? 'e.g. "looking for web redesign agency" Dubai, RFP AI automation'
                : source === 'upwork'
                  ? 'e.g. AI automation, React web app, marketing'
                  : source === 'rss'
                    ? 'Leave blank for all feed entries, or enter keywords'
                    : undefined
            }
          />
        </label>
        {(source === 'upwork' || source === 'web') && categories.length > 0 && (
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
        {source !== 'upwork' && (
          <label>
            Polling interval
            <select name="interval_minutes" defaultValue={String(defaultInterval)}>
              {nonUpworkIntervals.map((mins) => (
                <option key={mins} value={mins}>
                  {upworkIntervalLabels[mins]}
                </option>
              ))}
            </select>
          </label>
        )}
        {source === 'upwork' && (
          <div className="upwork-filters-grid">
            <label>
              Polling interval
              <select name="interval_minutes" defaultValue={String(defaultInterval)}>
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
              Max proposals
              <input
                name="max_proposals"
                type="number"
                min={1}
                max={500}
                defaultValue={editFilters.max_proposals ?? ''}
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
          <ActionWithTip id="signals.save_source">
            <button className="button primary" disabled={readOnly || busy}>
              {editing ? 'Save source' : 'Add source'}
            </button>
          </ActionWithTip>
          {editing && (
            <button
              className="button"
              type="button"
              disabled={readOnly || busy}
              onClick={() => {
                setEditing(undefined);
                setSource('upwork');
                setQueryText('');
                setFeedUrl('');
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </form>}
      {!!queries?.length && (
        <DataTable
          className="workspace-list signals-list"
          label="Signal sources"
          head={
            <>
              <th>Source</th>
              <th>Status</th>
              <th>Actions</th>
            </>
          }
        >
          {queries?.map((query) => (
            <tr key={query.id}>
              <td data-label="Source">
                <div>
                  <h3>
                    {query.source === 'upwork'
                      ? 'Upwork'
                      : query.source === 'rss'
                        ? 'RSS / Atom'
                        : label(query.source)}{' '}
                    · {query.query || query.board_token || query.feed_url}
                  </h3>
                </div>
              </td>
              <td data-label="Status">
                <div>
                  <p>
                    <Badge tone={query.enabled ? 'positive' : 'neutral'}>
                      {query.enabled ? 'Enabled' : 'Paused'}
                    </Badge>{' '}
                    · {query.last_run_at ? `Last run ${date(query.last_run_at)}` : 'No runs yet'}
                    {query.source === 'upwork'
                      ? ` · ${summarizeUpwork(query)}`
                      : query.interval_minutes
                        ? ` · ${upworkIntervalLabels[query.interval_minutes]}`
                        : ''}
                    {query.source === 'rss' && query.feed_url ? ` · ${query.feed_url}` : ''}
                  </p>
                  {query.last_error && <Alert>{query.last_error}</Alert>}
                </div>
              </td>
              <td data-label="Actions">
                <div className="signals-actions">
                  <ActionWithTip id="signals.run_source">
                    <button
                      className="button"
                      disabled={readOnly || busy}
                      onClick={() => void runNow(query)}
                      title={readOnly ? readOnlyTip : 'Pull matching posts right now'}
                    >
                      <Play size={14} />
                      Pull now
                    </button>
                  </ActionWithTip>
                  <Menu
                    label={
                      'More actions for ' +
                      (query.query || query.board_token || query.feed_url || label(query.source))
                    }
                    disabled={readOnly || busy}
                  >
                    <MenuItem tip="signals.save_source">
                      <button
                        className="button"
                        disabled={readOnly || busy}
                        onClick={() => {
                          setEditing(query);
                          setSource(query.source);
                          setQueryText(query.query);
                          setFeedUrl(query.feed_url ?? '');
                        }}
                      >
                        Edit
                      </button>
                    </MenuItem>
                    <MenuItem tip="signals.save_source">
                      <button
                        className="button"
                        disabled={readOnly || busy}
                        onClick={() =>
                          void write(`${base}/${query.id}`, {
                            method: 'PATCH',
                            body: json({ enabled: !query.enabled }),
                          })
                        }
                      >
                        {query.enabled ? 'Pause' : 'Enable'}
                      </button>
                    </MenuItem>
                    <MenuItem tip="signals.delete_source">
                      <button
                        className="button"
                        disabled={readOnly || busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Remove the ${label(query.source)} source for “${query.query || query.board_token || query.feed_url}”?`,
                            )
                          )
                            void write(`${base}/${query.id}`, { method: 'DELETE' }).then(
                              (removed) => {
                                if (removed && editing?.id === query.id) {
                                  setEditing(undefined);
                                  setSource('upwork');
                                  setQueryText('');
                                  setFeedUrl('');
                                }
                              },
                            );
                        }}
                      >
                        Remove
                      </button>
                    </MenuItem>
                  </Menu>
                </div>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
    </section>
  );
}
