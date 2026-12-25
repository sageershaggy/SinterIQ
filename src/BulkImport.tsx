import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { View, Worker } from '../shared/ai-workers';
import { defaultKeepWeekly, keptFor, weeklyOutlook } from '../shared/weekly-keep';
import {
  bulkPreview,
  bulkConfig,
  defaultDnaScore,
  type BulkRunsResponse,
  type BulkConfig,
  type BulkImport as Saved,
  type BulkPreviewResponse,
  type BulkRun,
  type BulkSelection,
  type BulkWorker,
} from '../shared/bulk-import';
import {
  LIBRARY_DEFAULT_QUALITY,
  LIBRARY_DEFAULT_TARGET,
  LIBRARY_PRIORITY_OPTIONS,
  LIBRARY_QUALITY_OPTIONS,
  type LibraryCatalog,
  type LibraryQualityLevel,
  type LibrarySettings,
} from '../shared/lead-library';
import { parseTimeZone } from '../shared/lead-filters';
import type { Assignee, Project } from '../shared/types';
import { api, ApiError, json, label } from './api';
import { estimateCatalogMatches, formatCount, formatCountryName } from './LeadLibrary';
import { ActionWithTip, Alert, InfoTip, Modal, PageHelp, Spinner } from './ui';
import './BulkImport.css';

const root = '/bulk-imports';
const message = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Could not reach IMT. Try again.';
type Board = BulkRunsResponse & { saved: Saved[] };
type Draft = { config: BulkConfig; saved?: Saved; retry?: string };
type Confirmation = { kind: 'stop'; run: BulkRun } | { kind: 'delete'; item: Saved };
type Command =
  | Confirmation
  | { kind: 'pause' | 'resume'; run: BulkRun }
  | { kind: 'run'; item: Saved }
  | { kind: 'save'; draft: Draft };

export function bulkDraft(project_id: number, saved?: Saved): Draft {
  if (saved) {
    const { name, criteria, total, split, workers, keep_weekly, schedule, dna, afterwards } = saved;
    return {
      saved,
      config: {
        project_id: saved.project_id,
        name,
        criteria,
        total,
        split,
        workers,
        keep_weekly,
        schedule,
        dna,
        afterwards,
      },
    };
  }
  return {
    config: {
      name: '',
      project_id,
      criteria: {
        services: [],
        countries: [],
        city: '',
        industry: '',
        quality: [...LIBRARY_DEFAULT_QUALITY],
        priority: ['A', 'B', 'C'],
        contact: 'both',
      },
      total: LIBRARY_DEFAULT_TARGET,
      split: 'even',
      workers: null,
      keep_weekly: { workers: { agy: defaultKeepWeekly } },
      schedule: { kind: 'now', stop_time: null },
      dna: { from_score: defaultDnaScore },
      afterwards: 'unassigned',
    },
  };
}

// Polls can replace the lists but never the open draft or its edit revision.
/** Saving starts a non-stop import only when it is new or was on another schedule. */
const startsNonstop = (config: BulkConfig, saved?: Saved | null) =>
  config.schedule.kind === 'nonstop' && saved?.schedule.kind !== 'nonstop';

export function bulkRequests(ui: {
  show: (board: Board) => void;
  loadError: (text: string) => void;
  busy: (busy: boolean) => void;
  error: (text: string) => void;
  edit: (draft: Draft | null) => void;
  close: () => void;
  notice: (text: string) => void;
}) {
  let poll: AbortController | undefined, action: AbortController | undefined;
  let board: Board | undefined;
  let expanded = false;
  async function refresh(older = false) {
    if (document.hidden || action || (poll && !older)) return;
    if (older && !board?.next_cursor) return;
    poll?.abort();
    const request = (poll = new AbortController());
    const { signal } = request;
    try {
      const [page, saved] = await Promise.all([
        api<BulkRunsResponse>(root + '/runs' + (older ? '?cursor=' + board!.next_cursor : ''), {
          signal,
        }),
        older ? board!.saved : api<Saved[]>(root, { signal }),
      ]);
      if (signal.aborted) return;
      // History is immutable. Keep loaded pages, dropping overlaps when the
      // newest page shifts. Only the current poll supplies open runs.
      const runs = older ? [...board!.runs, ...page.runs] : [...page.runs];
      if (!older && expanded) {
        const seen = new Set(runs.map((r) => r.id));
        for (const r of board!.runs) if (r.finished_at !== null && !seen.has(r.id)) runs.push(r);
      }
      const next_cursor = expanded && !older ? board!.next_cursor : page.next_cursor;
      expanded ||= older;
      board = { runs, saved, next_cursor };
      ui.show(board);
      ui.loadError('');
    } catch (error) {
      if (!signal.aborted) {
        ui.loadError(
          message(error) + (older ? ' Choose Show more to retry.' : ' Retrying in five seconds.'),
        );
        // The other read may still be waiting to try again. The next look asks for both.
        request.abort();
      }
    } finally {
      if (poll === request) poll = undefined;
    }
  }
  const pollLatest = () => void refresh();
  function watch() {
    void refresh();
    const timer = setInterval(pollLatest, 5000);
    document.addEventListener('visibilitychange', pollLatest);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', pollLatest);
      poll?.abort();
      action?.abort();
      poll = action = undefined;
    };
  }
  // Keep uncertain requests independent so another action or a poll cannot
  // turn a retry into a second save or start.
  const pending = new Map<string, { body: string; id: string }>();
  async function write<T extends { id: number }>(
    path: string,
    method: string,
    data: object,
    signal: AbortSignal,
  ) {
    const body = json(data);
    const prior = pending.get(path);
    const id = prior?.body === body ? prior.id : crypto.randomUUID();
    pending.set(path, { body, id });
    try {
      const result = await api<T>(path, {
        method,
        body: json({ ...data, request_id: id }),
        signal,
      });
      if (!Number.isSafeInteger(result?.id)) throw new Error('Missing response ID');
      pending.delete(path);
      return result;
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) pending.delete(path);
      throw error;
    }
  }
  async function change(command: Command) {
    if (action) return;
    poll?.abort();
    poll = undefined;
    const request = (action = new AbortController());
    const { signal } = request;
    ui.busy(true);
    ui.error('');
    ui.notice('');
    const start = (item: Saved) =>
      write<BulkRun>(root + '/' + item.id + '/run', 'POST', { revision: item.revision }, signal);
    const post = (path: string) =>
      api<BulkRun>(root + path, { method: 'POST', body: json({}), signal });
    try {
      let result: string;
      if (command.kind === 'save') {
        const { config, saved, retry } = command.draft;
        const item =
          saved && retry === json(config)
            ? saved
            : await write<Saved>(
                saved ? root + '/' + saved.id : root,
                saved ? 'PUT' : 'POST',
                saved ? { ...config, revision: saved.revision } : config,
                signal,
              );
        if (signal.aborted) return;
        result = 'Import saved.';
        if (config.schedule.kind === 'now') {
          try {
            await start(item);
            result = 'Import saved and queued.';
          } catch (error) {
            if (!signal.aborted) {
              const stale = error instanceof ApiError && error.status === 409;
              ui.edit(stale ? null : { config, saved: item, retry: json(config) });
              ui.error('Import saved. ' + message(error));
            }
            return;
          }
        }
        if (startsNonstop(config, saved)) result = 'Import saved and queued.';
        if (!signal.aborted) ui.edit(null);
      } else if (command.kind === 'delete') {
        await api(root + '/' + command.item.id, {
          method: 'DELETE',
          body: json({ revision: command.item.revision }),
          signal,
        });
        result = 'Import deleted. History is still available.';
      } else if (command.kind === 'run') {
        await start(command.item);
        result = 'Run queued.';
      } else {
        await post('/runs/' + command.run.id + '/' + command.kind);
        result = { pause: 'Run paused.', resume: 'Run resumed.', stop: 'Run stopped.' }[
          command.kind
        ];
      }
      if (!signal.aborted) {
        ui.close();
        ui.notice(result);
      }
    } catch (error) {
      if (signal.aborted) return;
      const conflict = command.kind === 'save' && error instanceof ApiError && error.status === 409;
      ui.error(
        message(error) +
          (conflict
            ? ' Your changes are still here. Copy them before you cancel and reopen the latest version.'
            : ''),
      );
    } finally {
      if (action === request) {
        action = undefined;
        ui.busy(false);
        void refresh();
      }
    }
  }
  return { watch, change, more: () => refresh(true) };
}

type Preview = { body: string; data?: BulkPreviewResponse; error?: string };
export function requestPreview(body: string, show: (result: Preview) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(async () => {
    try {
      const data = await api<BulkPreviewResponse>(root + '/preview', {
        method: 'POST',
        body,
        signal,
      });
      if (!signal.aborted) show({ body, data });
    } catch (error) {
      if (!signal.aborted) show({ body, error: message(error) });
    }
  }, 500);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

function toggle<T>(items: T[], item: T) {
  return items.includes(item) ? items.filter((value) => value !== item) : [...items, item];
}

export function withCriteria(config: BulkConfig, criteria: BulkConfig['criteria']): BulkConfig {
  const { split } = config;
  if (split === 'even' || criteria.services.length * criteria.countries.length > 40)
    return { ...config, criteria, split: 'even' };
  return {
    ...config,
    criteria,
    split: criteria.services.flatMap((service) =>
      criteria.countries.map(
        (country) =>
          split.find((p) => p.service === service && p.country === country) ?? {
            service,
            country,
            percent: 0,
          },
      ),
    ),
  };
}

export function workerIssue(chosen: BulkConfig['workers'], view?: View) {
  if (!chosen) return '';
  if (!chosen.length) return 'Choose at least one worker.';
  if (!view) return 'Wait for the worker limits to load.';
  for (const { key, limit } of chosen) {
    const worker = view.workers.find((w) => w.key === key);
    if (!worker || worker.state === 'removing')
      return 'Remove the missing worker or choose agy only.';
    if (!Number.isInteger(limit) || limit < 1 || limit > worker.limit)
      return 'Choose 1 to ' + worker.limit + ' companies at a time for ' + worker.name + '.';
  }
  return '';
}

// Countries with the most companies left come first. Left means the library's count for the ticked
// services (all services when none is ticked) and filters, minus what the project already took.
export function countriesLeft(
  { services, taken = [] }: LibraryCatalog,
  { services: ticked, contact, quality, priority }: BulkConfig['criteria'],
) {
  const left = new Map<string, number>();
  const used = new Map(taken.map((t) => [json([t.service, t.country]), t.count]));
  for (const service of services) {
    const counts = !ticked.length || ticked.includes(service.service);
    for (const { country } of service.countries) {
      const matches = counts
        ? estimateCatalogMatches(
            service,
            [country],
            contact,
            quality as LibraryQualityLevel[],
            priority,
          )
        : 0;
      const n = Math.max(0, matches - (used.get(json([service.service, country])) ?? 0));
      left.set(country, (left.get(country) ?? 0) + n);
    }
  }
  return new Map(
    [...left].sort(
      ([a, x], [b, y]) => y - x || formatCountryName(a).localeCompare(formatCountryName(b)),
    ),
  );
}

export function CatalogChoices({
  title,
  options,
  selected,
  change,
  left,
}: {
  title: 'Services' | 'Countries';
  options: string[];
  selected: string[];
  change: (values: string[]) => void;
  left?: Map<string, number>;
}) {
  const [search, setSearch] = useState('');
  const name = title === 'Countries' ? formatCountryName : (s: string) => s;
  const picked = new Set(selected);
  const query = search.trim().toLowerCase();
  const matches = options.filter((value) => name(value).toLowerCase().includes(query));
  const missing = selected.filter((value) => !options.includes(value));
  // Select all leaves out countries with nothing left. They can still be ticked one by one.
  const useful = matches.filter((value) => !left || left.get(value));
  const unpicked = useful.filter((value) => !picked.has(value));
  const group = title.toLowerCase();
  return (
    <fieldset>
      <legend>
        {title} · {selected.length} selected{' '}
        <InfoTip id={title === 'Services' ? 'bulk.services' : 'bulk.countries'} />
      </legend>
      <label>
        Search {group}
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        />
      </label>
      <div className="bulk-row bulk-pick">
        <ActionWithTip id="bulk.select_all">
          <button
            type="button"
            className="button secondary small"
            disabled={!unpicked.length}
            onClick={() => change([...selected, ...unpicked])}
          >
            {`Select ${query ? 'matching' : 'all'} ${group} (${formatCount(useful.length)})`}
          </button>
        </ActionWithTip>
        <ActionWithTip id="bulk.clear">
          <button
            type="button"
            className="button secondary small"
            disabled={!selected.length}
            onClick={() => change([])}
          >
            Clear {group}
          </button>
        </ActionWithTip>
      </div>
      <div className="bulk-options">
        {[...missing, ...matches].map((value) => (
          <label className="bulk-choice" key={value}>
            <input
              type="checkbox"
              checked={picked.has(value)}
              onChange={() => change(toggle(selected, value))}
            />
            {name(value)}
            {missing.includes(value) ? ' (no longer listed)' : ''}
            {left?.has(value) && (
              <small className="bulk-left">{formatCount(left.get(value)!)} left</small>
            )}
          </label>
        ))}
        {!matches.length && <p>No matches. Try a shorter search.</p>}
      </div>
    </fieldset>
  );
}

function Companies({
  projects,
  catalog,
  draft,
  patch,
}: {
  projects: Project[];
  catalog: LibraryCatalog;
  draft: Draft;
  patch: (fields: Partial<BulkConfig>) => void;
}) {
  const { config, saved } = draft;
  const c = config.criteria;
  const update = (fields: Partial<typeof c>) => patch(withCriteria(config, { ...c, ...fields }));
  const [taken, setTaken] = useState<LibraryCatalog['taken']>();
  useEffect(() => {
    const controller = new AbortController();
    setTaken(undefined);
    // Without this the list still works; it only leaves out what the project already took.
    api<LibraryCatalog>('/lead-library/catalog?project=' + config.project_id, {
      signal: controller.signal,
    })
      .then((fresh) => !controller.signal.aborted && setTaken(fresh.taken))
      .catch(() => {});
    return () => controller.abort();
  }, [config.project_id]);
  const left = useMemo(
    () => countriesLeft({ ...catalog, taken }, c),
    [catalog, taken, c.services, c.contact, c.quality, c.priority],
  );
  return (
    <>
      <h4>Companies</h4>
      <ActionWithTip id="bulk.project">
        <label>
          Project
          <select
            required
            value={config.project_id}
            disabled={!!saved}
            onChange={(e) =>
              patch({ project_id: Number(e.target.value), afterwards: 'unassigned' })
            }
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </ActionWithTip>
      <div className="bulk-fields">
        <CatalogChoices
          title="Services"
          options={catalog.services.map((s) => s.service)}
          selected={c.services}
          change={(services) => update({ services })}
        />
        <CatalogChoices
          title="Countries"
          options={[...left.keys()]}
          left={left}
          selected={c.countries}
          change={(countries) => update({ countries })}
        />
      </div>
      <div className="bulk-fields">
        <ActionWithTip id="bulk.city">
          <label>
            City (optional)
            <input
              maxLength={255}
              value={c.city}
              onChange={(e) => update({ city: e.target.value })}
            />
          </label>
        </ActionWithTip>
        <ActionWithTip id="bulk.industry">
          <label>
            Industry (optional)
            <input
              maxLength={255}
              value={c.industry}
              onChange={(e) => update({ industry: e.target.value })}
            />
          </label>
        </ActionWithTip>
        <ActionWithTip id="bulk.contact">
          <label>
            Contact
            <select
              value={c.contact}
              onChange={(e) => update({ contact: e.target.value as typeof c.contact })}
            >
              <option value="both">Both kinds</option>
              <option value="with">With a contact</option>
              <option value="website_only">Website only, no contact</option>
            </select>
          </label>
        </ActionWithTip>
      </div>
      <div className="bulk-fields">
        <fieldset>
          <legend>
            Quality <InfoTip id="bulk.quality" />
          </legend>
          {LIBRARY_QUALITY_OPTIONS.map(({ level, label }) => (
            <label className="bulk-choice" key={level}>
              <input
                type="checkbox"
                checked={c.quality.includes(level)}
                onChange={() => update({ quality: toggle(c.quality, level) })}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>
            Priority <InfoTip id="bulk.priority" />
          </legend>
          {LIBRARY_PRIORITY_OPTIONS.map(({ value, label }) => (
            <label className="bulk-choice" key={value}>
              <input
                type="checkbox"
                checked={c.priority.includes(value)}
                onChange={() => update({ priority: toggle(c.priority, value) })}
              />
              {label}
            </label>
          ))}
        </fieldset>
      </div>
    </>
  );
}

type Step = { config: BulkConfig; patch: (fields: Partial<BulkConfig>) => void };
function HowMany({ config, patch }: Step) {
  const { total, split, criteria } = config;
  const count = criteria.services.length * criteria.countries.length;
  const sum = split === 'even' ? 0 : split.reduce((n, p) => n + (p.percent || 0), 0);
  return (
    <>
      <h4>How many</h4>
      <div className="bulk-fields">
        <ActionWithTip id="bulk.total">
          <label>
            Total companies (up to 20,000)
            <input
              type="number"
              min={1}
              max={20000}
              required
              value={total || ''}
              onChange={(e) => patch({ total: Number(e.target.value) })}
            />
          </label>
        </ActionWithTip>
        <ActionWithTip id="bulk.split">
          <label>
            Split across {formatCount(count)} pairs
            <select
              value={split === 'even' ? 'even' : 'own'}
              onChange={(e) =>
                patch({
                  split:
                    e.target.value === 'even'
                      ? 'even'
                      : withCriteria({ ...config, split: [] }, criteria).split,
                })
              }
            >
              <option value="even">Split evenly</option>
              {count <= 40 && <option value="own">Set my own percentages</option>}
            </select>
          </label>
        </ActionWithTip>
      </div>
      {count > 40 && (
        <p>
          Own percentages are available for up to 40 pairs. Choose fewer services or countries to
          set them.
        </p>
      )}
      {split !== 'even' && (
        <>
          <div className="bulk-fields">
            {split.map(({ service, country, percent }, index) => (
              <label key={json([service, country])}>
                {service} · {formatCountryName(country)} (%)
                <input
                  type="number"
                  required
                  min={0}
                  max={100}
                  value={Number.isNaN(percent) ? '' : percent}
                  onChange={(e) =>
                    patch({
                      split: split.map((p, i) =>
                        i === index ? { ...p, percent: e.target.valueAsNumber } : p,
                      ),
                    })
                  }
                />
              </label>
            ))}
          </div>
          <p aria-live="polite">
            {sum}% assigned · {sum > 100 ? sum - 100 + '% over' : 100 - sum + '% left'} to reach
            100%. Use whole numbers.
          </p>
        </>
      )}
    </>
  );
}

function workerState(worker: Worker, view: View) {
  if (worker.state === 'removing') return 'No longer available';
  if (worker.state === 'signed_out') return 'Signed out';
  if (view.all_paused || worker.paused || worker.state === 'finishing') return 'Paused';
  return label(worker.state);
}

export function Workers({ config, patch, view }: Step & { view?: View }) {
  const { workers, keep_weekly: keep } = config;
  const setKeep = (key: string, percent: number) => ({
    ...keep,
    workers: { ...keep?.workers, [key]: percent },
  });
  // The percent of an unticked worker stays: the batch in progress still uses that worker, and it is
  // there again when the worker is ticked again. An empty field would block saving, so it goes.
  const untick = (key: string) => setKeep(key, keptFor(keep, key) || 0);
  const tick = (key: string) =>
    setKeep(key, keep?.workers?.[key as BulkWorker['key']] ?? keep?.percent ?? defaultKeepWeekly);
  const keepField = (key: string, shown?: View['workers'][number]) => {
    const percent = keptFor(keep, key),
      name = shown?.name ?? key;
    return (
      <>
        <ActionWithTip id="bulk.keep_percent">
          <label>
            Keep % of its week (0 to 90)
            <input
              type="number"
              aria-label={name + ' percent of the week to keep'}
              required
              min={0}
              max={90}
              value={Number.isNaN(percent) ? '' : percent}
              onChange={(e) => patch({ keep_weekly: setKeep(key, e.target.valueAsNumber) })}
            />
          </label>
        </ActionWithTip>
        {shown && percent >= 0 && percent <= 90 && (
          <p className="bulk-outlook">
            {weeklyOutlook(shown, percent, config.project_id, Date.now())}
          </p>
        )}
      </>
    );
  };
  return (
    <>
      <h4>Workers</h4>
      <ActionWithTip id="bulk.workers">
        <label>
          Who checks the companies
          <select
            value={workers ? 'chosen' : 'agy'}
            onChange={(e) => {
              if (e.target.value === 'agy') patch({ workers: null, keep_weekly: tick('agy') });
              else patch({ workers: [], keep_weekly: untick('agy') });
            }}
          >
            <option value="agy">agy only</option>
            <option value="chosen">Choose workers</option>
          </select>
        </label>
      </ActionWithTip>
      <p>
        Codex and Claude check companies only when you choose them here. Each number is a ceiling
        for this run. Lower limits and pauses in AI workers always apply.
      </p>
      {view?.all_paused && (
        <p>All workers are paused. Resume them in AI workers to continue checks.</p>
      )}
      {workers && view && (
        <>
          {view.workers.length === 0 && <p>No workers available. Add one in AI workers.</p>}
          {view.workers.map((worker) => {
            const selected = workers.find((w) => w.key === worker.key);
            return (
              <div className="bulk-row bulk-worker" key={worker.id}>
                <label className="bulk-choice">
                  <input
                    type="checkbox"
                    checked={!!selected}
                    disabled={!selected && worker.state === 'removing'}
                    onChange={() => {
                      const chosen = selected
                        ? workers.filter((w) => w !== selected)
                        : [
                            ...workers,
                            { key: worker.key as BulkWorker['key'], limit: worker.limit },
                          ];
                      patch({
                        workers: chosen,
                        keep_weekly: selected ? untick(worker.key) : tick(worker.key),
                      });
                    }}
                  />
                  {worker.name}
                  {worker.usual_name !== worker.name && (
                    <>
                      {' '}
                      <small className="worker-usual">({worker.usual_name})</small>
                    </>
                  )}{' '}
                  · {workerState(worker, view)}
                </label>
                {selected && (
                  <ActionWithTip id="bulk.limit">
                    <label>
                      Companies at a time (1 to {worker.limit})
                      <input
                        type="number"
                        aria-label={worker.name + ' companies at a time'}
                        required
                        min={1}
                        max={worker.limit}
                        value={selected.limit || ''}
                        onChange={(e) =>
                          patch({
                            workers: workers.map((w) =>
                              w === selected ? { ...w, limit: Number(e.target.value) } : w,
                            ),
                          })
                        }
                      />
                    </label>
                  </ActionWithTip>
                )}
                {selected && keepField(worker.key, worker)}
              </div>
            );
          })}
          {workers
            .filter((w) => !view.workers.some((v) => v.key === w.key))
            .map((w) => (
              <label className="bulk-choice" key={w.key}>
                <input
                  type="checkbox"
                  checked
                  onChange={() =>
                    patch({ workers: workers.filter((v) => v !== w), keep_weekly: untick(w.key) })
                  }
                />
                {w.key} is no longer there. Clear this choice.
              </label>
            ))}
        </>
      )}
      {!workers && (
        <div className="bulk-row bulk-worker">
          {keepField(
            'agy',
            view?.workers.find((w) => w.key === 'agy'),
          )}
        </div>
      )}
      <p>
        A worker stops here when only the percent you keep is left and it would run out before its
        weekly reset. Daily work can still use it. On agy this comes on top of the share the
        project’s AI settings leave to other tools.
      </p>
    </>
  );
}

function Dna({ config: { dna }, patch }: Step) {
  return (
    <>
      <h4>DNA check</h4>
      <div className="bulk-fields">
        <ActionWithTip id="bulk.dna">
          <label className="bulk-choice">
            <input
              type="checkbox"
              checked={!!dna}
              onChange={() => patch({ dna: dna ? null : { from_score: defaultDnaScore } })}
            />
            Run a DNA check on companies that score well
          </label>
        </ActionWithTip>
        {dna && (
          <ActionWithTip id="bulk.dna_score">
            <label>
              AI score at or above
              <input
                type="number"
                required
                min={0}
                max={100}
                value={Number.isNaN(dna.from_score) ? '' : dna.from_score}
                onChange={(e) => patch({ dna: { from_score: e.target.valueAsNumber } })}
              />
            </label>
          </ActionWithTip>
        )}
      </div>
      {dna && (
        <p>Each check takes about two minutes of a worker’s time, so the run takes longer.</p>
      )}
    </>
  );
}

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function When({ config, patch, zone }: Step & { zone: string }) {
  const s = config.schedule;
  const stop_time = s.stop_time;
  function choose(kind: string) {
    const time = 'time' in s ? s.time : '09:00';
    if (kind === 'nonstop') patch({ schedule: { kind, stop_time: null } });
    if (kind === 'now') patch({ schedule: { kind, stop_time } });
    if (kind === 'once') patch({ schedule: { kind, date: '', time, stop_time } });
    if (kind === 'weekdays') patch({ schedule: { kind, days: [], time, stop_time } });
  }
  return (
    <>
      <h4>When</h4>
      <p>Workspace time zone · {zone}</p>
      <div className="bulk-fields">
        <ActionWithTip id="bulk.when">
          <label>
            Start
            <select value={s.kind} onChange={(e) => choose(e.target.value)}>
              <option value="now">Now</option>
              <option value="once">Once</option>
              <option value="weekdays">On chosen weekdays</option>
              <option value="nonstop">Non-stop, one run after another</option>
            </select>
          </label>
        </ActionWithTip>
        {s.kind === 'once' && (
          <ActionWithTip id="bulk.date">
            <label>
              Start date
              <input
                type="date"
                required
                value={s.date}
                onChange={(e) => patch({ schedule: { ...s, date: e.target.value } })}
              />
            </label>
          </ActionWithTip>
        )}
        {'time' in s && (
          <ActionWithTip id="bulk.time">
            <label>
              Start time
              <input
                type="time"
                required
                value={s.time}
                onChange={(e) => patch({ schedule: { ...s, time: e.target.value } })}
              />
            </label>
          </ActionWithTip>
        )}
        {s.kind !== 'nonstop' && (
          <ActionWithTip id="bulk.stop_time">
            <label>
              Stop time (optional)
              <input
                type="time"
                value={s.stop_time ?? ''}
                onChange={(e) => patch({ schedule: { ...s, stop_time: e.target.value || null } })}
              />
            </label>
          </ActionWithTip>
        )}
      </div>
      {s.kind === 'weekdays' && (
        <fieldset>
          <legend>
            Repeat on <InfoTip id="bulk.days" />
          </legend>
          <div className="bulk-row">
            {weekdays.map((day, i) => (
              <label className="bulk-choice" key={day}>
                <input
                  type="checkbox"
                  checked={s.days.includes(i + 1)}
                  onChange={() => patch({ schedule: { ...s, days: toggle(s.days, i + 1) } })}
                />
                {day}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {s.kind === 'nonstop' && (
        <p>The next run starts when one ends. Stop the current run to end the cycle.</p>
      )}
      {stop_time && <p>Companies not checked by then wait for the next run.</p>}
    </>
  );
}

function Afterwards({ config, patch }: Step) {
  const { project_id, afterwards } = config;
  const [people, setPeople] = useState<Assignee[]>();
  const [error, setError] = useState('');
  const share = afterwards !== 'unassigned';
  useEffect(() => {
    if (!share) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPeople(undefined);
    setError('');
    api<Assignee[]>('/projects/' + project_id + '/assignees', { signal })
      .then((rows) => {
        if (!signal.aborted) setPeople(rows);
      })
      .catch((err) => {
        if (!signal.aborted) setError(message(err));
      });
    return () => controller.abort();
  }, [project_id, share]);
  return (
    <>
      <h4>Afterwards</h4>
      <ActionWithTip id="bulk.after">
        <label>
          Assignment
          <select
            value={share ? 'share' : 'unassigned'}
            onChange={(e) => patch({ afterwards: e.target.value === 'share' ? [] : 'unassigned' })}
          >
            <option value="unassigned">Leave unassigned</option>
            <option value="share">Share evenly between chosen people</option>
          </select>
        </label>
      </ActionWithTip>
      {share && (
        <fieldset>
          <legend>
            Project members <InfoTip id="bulk.people" />
          </legend>
          {error ? (
            <Alert>{error} Select Leave unassigned and choose sharing again to retry.</Alert>
          ) : !people ? (
            <Spinner text="Loading project members…" />
          ) : (
            <div className="bulk-row">
              {!people.length && <p>Add a member in Team or leave companies unassigned.</p>}
              {people.map((person) => (
                <label className="bulk-choice" key={person.id}>
                  <input
                    type="checkbox"
                    checked={afterwards.includes(person.id)}
                    onChange={() => patch({ afterwards: toggle(afterwards, person.id) })}
                  />
                  {person.name}
                </label>
              ))}
              {afterwards
                .filter((id) => !people.some((p) => p.id === id))
                .map((id) => (
                  <label className="bulk-choice" key={id}>
                    <input
                      type="checkbox"
                      checked
                      onChange={() => patch({ afterwards: toggle(afterwards, id) })}
                    />
                    Member #{id} is no longer available. Clear this choice.
                  </label>
                ))}
            </div>
          )}
        </fieldset>
      )}
    </>
  );
}

type Pair = BulkPreviewResponse['pairs'][number] | BulkRun['pairs'][number];
function Pairs({ pairs }: { pairs: Pair[] }) {
  const [limit, setLimit] = useState(20);
  return (
    <>
      <ul className="bulk-pairs">
        {pairs.slice(0, limit).map((p) => (
          <li key={json([p.service, p.country])}>
            <span>
              {p.service} · {formatCountryName(p.country)}
            </span>
            <span>
              {formatCount(p.wanted)} wanted ·{' '}
              {'matching' in p
                ? formatCount(p.matching) +
                  ' matching · ' +
                  formatCount(Math.max(0, p.wanted - p.matching)) +
                  ' short'
                : formatCount(p.imported) + ' imported · ' + formatCount(p.missing) + ' missing'}
            </span>
            {'reason' in p && p.reason && <small>{p.reason}</small>}
          </li>
        ))}
      </ul>
      {pairs.length > limit && (
        <ActionWithTip id="bulk.pairs">
          <button type="button" className="button secondary" onClick={() => setLimit(limit + 20)}>
            Show more pairs
          </button>
        </ActionWithTip>
      )}
    </>
  );
}

function duration(minutes: number) {
  const [n, unit] = minutes < 120 ? [minutes, 'minute'] : [Math.round(minutes / 60), 'hour'];
  return formatCount(n) + ' ' + unit + (n === 1 ? '' : 's');
}

export function PreviewSummary({ data }: { data: BulkPreviewResponse }) {
  const short = data.pairs.reduce((n, p) => n + Math.max(0, p.wanted - p.matching), 0);
  const minutes = data.estimated_minutes;
  return (
    <>
      <p role="status">
        <strong>
          {short ? 'At least ' + formatCount(short) + ' short' : 'No shortfall in the catalogue'}
        </strong>{' '}
        · {minutes === null ? 'Time estimate not yet available' : 'About ' + duration(minutes)}
      </p>
      <p>{data.note} IMT skips duplicate companies and keeps your filters if matches run short.</p>
      <Pairs pairs={data.pairs} />
    </>
  );
}

export function selectionBody({ project_id, criteria, total, split }: BulkConfig) {
  const selection: BulkSelection = { project_id, criteria, total, split };
  const check = bulkPreview.safeParse(selection);
  return check.success ? json(check.data) : '';
}

function selectionIssue({ criteria: c, total }: BulkConfig) {
  if (!c.services.length || !c.countries.length)
    return 'Choose at least one service and country to see the preview.';
  if (
    c.services.length > 1000 ||
    c.countries.length > 1000 ||
    c.services.length * c.countries.length > 20000
  )
    return 'Choose up to 1,000 services and 1,000 countries, with at most 20,000 pairs.';
  if (!c.quality.length || !c.priority.length) return 'Choose at least one quality and priority.';
  if (!Number.isInteger(total) || total < 1 || total > 20000)
    return 'Enter a whole number from 1 to 20,000.';
  return 'Give each pair a whole percentage and make the total 100%.';
}

type Setup = { catalog: LibraryCatalog; zone: string; connected: boolean };
export function ImportForm({
  draft,
  projects,
  setup,
  view,
  busy,
  error,
  edit,
  save,
  cancel,
}: {
  draft: Draft;
  projects: Project[];
  setup: Setup;
  view?: View;
  busy: boolean;
  error: string;
  edit: (d: Draft) => void;
  save: () => void;
  cancel: () => void;
}) {
  const { config, saved, retry } = draft;
  const patch = (fields: Partial<BulkConfig>) =>
    edit({ ...draft, config: { ...config, ...fields } });
  const [preview, setPreview] = useState<Preview>();
  const [attempt, setAttempt] = useState(0);
  const body = selectionBody(config);
  useEffect(() => {
    setPreview(undefined);
    if (body) return requestPreview(body, setPreview);
  }, [body, attempt]);
  const result = preview?.body === body ? preview : undefined;
  const issue =
    workerIssue(config.workers, view) ||
    (config.schedule.kind === 'weekdays' && !config.schedule.days.length
      ? 'Choose at least one weekday.'
      : '') ||
    (config.afterwards !== 'unassigned' && !config.afterwards.length
      ? 'Choose someone to share the companies with.'
      : '');
  const now = config.schedule.kind === 'now' || startsNonstop(config, saved);
  const valid = result?.data && !issue && bulkConfig.safeParse(config).success;
  return (
    <form
      className="bulk-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) save();
      }}
    >
      <h3>{saved ? 'Edit bulk import' : 'New bulk import'}</h3>
      <ActionWithTip id="bulk.name">
        <label>
          Name
          <input
            autoFocus
            required
            pattern=".*\S.*"
            maxLength={120}
            readOnly={busy}
            value={config.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
      </ActionWithTip>
      <fieldset className="bulk-steps" disabled={busy}>
        <Companies projects={projects} catalog={setup.catalog} draft={draft} patch={patch} />
        <HowMany config={config} patch={patch} />
        <Workers config={config} patch={patch} view={view} />
        <Dna config={config} patch={patch} />
        <When config={config} patch={patch} zone={setup.zone} />
        <Afterwards config={config} patch={patch} />
      </fieldset>
      <h4>Preview</h4>
      {!body ? (
        <p role="status">{selectionIssue(config)}</p>
      ) : result?.data ? (
        <PreviewSummary data={result.data} />
      ) : result?.error ? (
        <div className="bulk-row">
          <Alert>{result.error}</Alert>
          <ActionWithTip id="bulk.preview">
            <button
              type="button"
              className="button secondary"
              onClick={() => setAttempt(attempt + 1)}
            >
              Try preview again
            </button>
          </ActionWithTip>
        </div>
      ) : (
        <Spinner text="Checking the library…" />
      )}
      {issue && <p role="status">{issue}</p>}
      {error && <Alert>{error}</Alert>}
      <div className="bulk-row">
        <ActionWithTip id={now ? 'bulk.start' : 'bulk.save'}>
          <button className="button primary" type="submit" disabled={busy || !valid}>
            {retry === json(config) ? 'Retry start' : now ? 'Save and start' : 'Save'}
          </button>
        </ActionWithTip>
        <ActionWithTip id="bulk.cancel">
          <button className="button secondary" type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}

function workspaceClock(zone: string) {
  const tz = parseTimeZone(zone);
  const timeZone = tz?.kind === 'iana' ? tz.zone : 'UTC';
  const offset = tz?.kind === 'offset' ? tz.minutes * 60000 : 0;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  });
  return (at: number) => formatter.format(at + offset);
}

const workerLabel = (key: string) =>
  key.startsWith('agy') ? key.replace('-', ' ') : label(key.replace('-', ' '));

type Controls = {
  busy: boolean;
  change: (command: Command) => void;
  confirm: (command: Confirmation) => void;
};
function RunRow({
  run,
  project,
  stamp,
  busy,
  change,
  confirm,
}: Controls & { run: BulkRun; project: string; stamp: (at: number) => string }) {
  const queued = run.status === 'queued';
  const ended = run.finished_at !== null;
  const total = run.pairs.reduce((n, p) => n + p.wanted, run.carried);
  const state =
    run.status === 'carry'
      ? 'Checking previous companies'
      : run.dna?.running
        ? 'Running DNA checks'
        : label(run.status);
  const missing = run.pairs.reduce((n, p) => n + p.missing, 0);
  const speed = run.companies_per_minute;
  const counts = [
    ['Imported', run.imported],
    ['Qualified', run.qualified],
    ['Needs review', run.needs_review],
    ['Potential partners', run.potential_partner],
    ['Not a target', run.not_a_target],
    ['Failed', run.failed],
    ...(run.handled_elsewhere ? [['Handled elsewhere', run.handled_elsewhere] as const] : []),
    ['Waiting', run.waiting],
    ...(run.dna
      ? ([
          ['DNA done', run.dna.done],
          ...(run.dna.failed ? [['DNA failed', run.dna.failed] as const] : []),
          ...(ended ? [] : [['DNA waiting', run.dna.waiting] as const]),
        ] as const)
      : []),
  ] as const;
  return (
    <article className="bulk-entry">
      <div className="bulk-row bulk-between">
        <div>
          <strong>{run.name}</strong> · {project}
          <p aria-live={ended ? 'off' : 'polite'}>
            {run.paused ? 'Paused · ' : ''}
            {state} · {formatCount(run.checked)} of {formatCount(total)} checked
          </p>
        </div>
        {!ended && (
          <div className="bulk-row">
            <ActionWithTip id={run.paused ? 'bulk.resume' : 'bulk.pause'}>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => change({ kind: run.paused ? 'resume' : 'pause', run })}
              >
                {run.paused ? 'Resume' : 'Pause'}
              </button>
            </ActionWithTip>
            <ActionWithTip id="bulk.stop">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => confirm({ kind: 'stop', run })}
              >
                Stop
              </button>
            </ActionWithTip>
          </div>
        )}
      </div>
      {!ended && !queued && (
        <progress
          aria-label={'Companies checked for ' + run.name}
          max={total}
          value={run.checked}
        />
      )}
      <p>
        {run.started_at === null ? 'Scheduled' : 'Started'}{' '}
        {stamp(run.started_at ?? run.scheduled_at)}
        {run.finished_at !== null
          ? ' · Ended ' + stamp(run.finished_at)
          : run.stop_at !== null
            ? ' · Stops ' + stamp(run.stop_at)
            : ''}
        {run.carried > 0 && ' · ' + formatCount(run.carried) + ' from earlier runs'}
      </p>
      {!queued && (
        <dl>
          {counts.map(([title, value]) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd>{formatCount(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {!ended && !queued && (
        <p>
          {speed === null
            ? 'Measuring speed'
            : speed.toLocaleString('en-US', { maximumFractionDigits: 2 }) +
              ' companies per minute'}{' '}
          ·{' '}
          {run.estimated_finish === null
            ? 'Finish time unknown'
            : 'Estimated finish ' + stamp(run.estimated_finish)}
        </p>
      )}
      {run.reason && <p role="status">{run.reason}</p>}
      {!!run.kept_back?.length && (
        <p>
          Keeping part of the weekly limit:{' '}
          {run.kept_back
            .map(
              (w) =>
                (w.name ?? workerLabel(w.key)) +
                ' (the last ' +
                w.percent +
                '%, back about ' +
                stamp(w.until) +
                ')',
            )
            .join(', ')}
        </p>
      )}
      {ended && (
        <details>
          <summary>
            Services and countries
            {missing > 0 && ' · ' + formatCount(missing) + ' missing'}
          </summary>
          <Pairs
            pairs={run.pairs.map((p) => (p.reason === run.reason ? { ...p, reason: null } : p))}
          />
        </details>
      )}
    </article>
  );
}

function summarize(items: string[]) {
  return (
    items.slice(0, 2).join(', ') + (items.length > 2 ? ' + ' + (items.length - 2) + ' more' : '')
  );
}

export function ImportLists({
  board,
  more,
  projects,
  zone,
  ready,
  editing,
  edit,
  children,
  ...controls
}: Controls & {
  board: Board;
  more: () => void;
  projects: Project[];
  zone: string;
  ready: boolean;
  editing: boolean;
  children?: ReactNode;
  edit: (item?: Saved) => void;
}) {
  const { busy, change, confirm } = controls;
  const { saved, runs } = board;
  const stamp = useMemo(() => workspaceClock(zone), [zone]);
  const project = (id: number) => projects.find((p) => p.id === id)?.name ?? 'Project #' + id;
  const current = runs.filter((r) => r.finished_at === null && r.status !== 'queued');
  const queued = runs.filter((r) => r.status === 'queued').reverse();
  const history = runs.filter((r) => r.finished_at !== null);
  const running = (item: Saved) =>
    runs.some((r) => r.import_id === item.id && r.finished_at === null);
  const row = (run: BulkRun) => (
    <RunRow key={run.id} run={run} project={project(run.project_id)} stamp={stamp} {...controls} />
  );
  return (
    <>
      {current.length > 0 && (
        <div className="bulk-section">
          <h3>In progress</h3>
          {current.map(row)}
        </div>
      )}
      {queued.length > 0 && (
        <div className="bulk-section">
          <h3>Queued</h3>
          <p>One run at a time per project. Runs start in the order shown.</p>
          {queued.map(row)}
        </div>
      )}
      <div className="bulk-section">
        <div className="bulk-row bulk-between">
          <h3>Saved imports</h3>
          {!editing && (
            <ActionWithTip id="bulk.new">
              <button
                type="button"
                className="button primary"
                disabled={busy || !ready}
                onClick={() => edit()}
              >
                New bulk import
              </button>
            </ActionWithTip>
          )}
        </div>
        {!saved.length && !editing && ready && (
          <p>Choose New bulk import to set up your first run.</p>
        )}
        {saved.map((item) => (
          <article className="bulk-entry bulk-row bulk-between" key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <p>
                {formatCount(item.total)} companies · {summarize(item.criteria.services)} ·{' '}
                {summarize(item.criteria.countries.map(formatCountryName))} ·{' '}
                {project(item.project_id)}
              </p>
              <p>
                {item.schedule.kind === 'nonstop'
                  ? running(item)
                    ? 'Non-stop, one run after another'
                    : item.next_at !== null
                      ? 'Non-stop, next run ' + stamp(item.next_at)
                      : 'Non-stop, now stopped. Choose Run now to start it again'
                  : item.next_at === null
                    ? 'Runs when you start it'
                    : 'Next start ' + stamp(item.next_at)}
              </p>
            </div>
            <div className="bulk-row">
              <ActionWithTip id="bulk.run">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || !ready || (item.schedule.kind === 'nonstop' && running(item))}
                  onClick={() => change({ kind: 'run', item })}
                >
                  Run now
                </button>
              </ActionWithTip>
              <ActionWithTip id="bulk.edit">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || !ready || editing}
                  onClick={() => edit(item)}
                >
                  Edit
                </button>
              </ActionWithTip>
              <ActionWithTip id="bulk.delete">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || editing}
                  onClick={() => confirm({ kind: 'delete', item })}
                >
                  Delete
                </button>
              </ActionWithTip>
            </div>
          </article>
        ))}
      </div>
      {children}
      <div className="bulk-section">
        <h3>History</h3>
        {!history.length && <p>Start a run to see its results here once it ends.</p>}
        {history.map(row)}
        {board.next_cursor !== null && (
          <ActionWithTip id="bulk.more">
            <button type="button" className="button secondary" disabled={busy} onClick={more}>
              Show more
            </button>
          </ActionWithTip>
        )}
      </div>
    </>
  );
}

export function ConfirmImport({
  dialog,
  busy,
  error,
  close,
  change,
}: {
  dialog: Confirmation;
  busy: boolean;
  error: string;
  close: () => void;
  change: Controls['change'];
}) {
  const stop = dialog.kind === 'stop';
  return (
    <Modal
      title={stop ? 'Stop ' + dialog.run.name + '?' : 'Delete ' + dialog.item.name + '?'}
      onClose={close}
    >
      <p>
        {stop
          ? 'Only this run stops. A non-stop import also stops repeating until you choose Run now. Imported companies, completed checks, the saved import and its schedule stay in IMT.'
          : 'This removes the saved import and its schedule. Imported companies, checks and run history stay in IMT.'}
      </p>
      {error && <Alert>{error}</Alert>}
      <div className="form-actions">
        <ActionWithTip id="bulk.close">
          <button type="button" className="button secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
        </ActionWithTip>
        <ActionWithTip id={stop ? 'bulk.confirm_stop' : 'bulk.confirm_delete'}>
          <button
            type="button"
            className="button danger"
            disabled={busy}
            onClick={() => change(dialog)}
          >
            {stop ? 'Stop' : 'Delete'}
          </button>
        </ActionWithTip>
      </div>
    </Modal>
  );
}

export function BulkImport({ projects }: { projects: Project[] }) {
  const active = projects.filter((p) => !p.archived_at);
  const first = active[0]?.id;
  const [board, setBoard] = useState<Board>();
  const [setup, setSetup] = useState<Setup>();
  const [view, setView] = useState<View>();
  const [setupError, setSetupError] = useState('');
  const [workerError, setWorkerError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [draft, edit] = useState<Draft | null>(null);
  const [dialog, setDialog] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [requests] = useState(() =>
    bulkRequests({
      show: setBoard,
      edit,
      close: () => setDialog(null),
      busy: setBusy,
      loadError: setLoadError,
      error: setError,
      notice: setNotice,
    }),
  );
  useEffect(requests.watch, [requests]);
  useEffect(() => {
    if (!first) return;
    const controller = new AbortController();
    const { signal } = controller;
    setSetupError('');
    // Daily share uses the same workspace clock as the bulk scheduler, including
    // the working hours fallback when no workspace zone has been saved.
    Promise.all([
      api<LibraryCatalog>('/lead-library/catalog', { signal }),
      api<LibrarySettings>('/lead-library/settings', { signal }),
      api<{ time_zone: string }>('/projects/' + first + '/assignment-rules/daily-share', {
        signal,
      }),
    ])
      .then(([catalog, { connected }, { time_zone }]) => {
        if (!signal.aborted) setSetup({ catalog, connected, zone: time_zone });
      })
      .catch((err) => {
        if (!signal.aborted) setSetupError(message(err));
      });
    return () => controller.abort();
  }, [first, attempt]);

  const editing = !!draft;
  useEffect(() => {
    if (!editing) return;
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const next = await api<View>('/ai-workers', { signal });
        if (!signal.aborted) {
          setView(next);
          setWorkerError('');
        }
      } catch (err) {
        if (!signal.aborted)
          setWorkerError(message(err) + ' Retrying worker limits in five seconds.');
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [editing]);

  function open(item?: Saved) {
    setError('');
    setNotice('');
    setView(undefined);
    setWorkerError('');
    edit(bulkDraft(first, item));
  }
  const ready = !!first && !!setup?.connected && !!setup.catalog.services.length;
  const controls = {
    busy,
    change: requests.change,
    confirm: (command: Confirmation) => {
      setError('');
      setDialog(command);
    },
  };
  return (
    <section className="panel bulk-import" id="settings-bulk-import" aria-labelledby="bulk-title">
      <div className="section-title">
        <h2 id="bulk-title">Bulk import</h2>
      </div>
      <PageHelp id="settings:bulk-import" role="admin" compact />
      {loadError && <Alert>{loadError}</Alert>}
      {!first ? (
        <p>Create or restore a project in Settings → Projects to import companies.</p>
      ) : setupError ? (
        <div className="bulk-row">
          <Alert>{setupError}</Alert>
          <ActionWithTip id="bulk.reload">
            <button
              type="button"
              className="button secondary"
              onClick={() => setAttempt(attempt + 1)}
            >
              Try again
            </button>
          </ActionWithTip>
        </div>
      ) : !setup ? (
        <Spinner text="Loading the library and workspace time zone…" />
      ) : !ready ? (
        <p>
          {setup.connected ? 'Refresh the catalogue' : 'Connect the library'} in{' '}
          <ActionWithTip id="bulk.library">
            <a href="#settings?section=lead-library">Settings → Lead Library</a>
          </ActionWithTip>{' '}
          before starting an import.
        </p>
      ) : (
        <p>All times in {setup.zone}.</p>
      )}
      {!board && !loadError && <Spinner text="Loading saved imports and runs…" />}
      <div role="status">{busy ? 'Updating import…' : notice}</div>
      {!dialog && !editing && error && <Alert>{error}</Alert>}
      {board && (
        <ImportLists
          board={board}
          more={requests.more}
          projects={active}
          zone={setup?.zone ?? 'UTC'}
          ready={ready}
          editing={editing}
          edit={open}
          {...controls}
        >
          {draft && setup && (
            <>
              {workerError && <Alert>{workerError}</Alert>}
              <ImportForm
                draft={draft}
                projects={active}
                setup={setup}
                view={workerError ? undefined : view}
                busy={busy}
                error={dialog ? '' : error}
                edit={edit}
                save={() => requests.change({ kind: 'save', draft })}
                cancel={() => {
                  setError('');
                  edit(null);
                }}
              />
            </>
          )}
        </ImportLists>
      )}
      {dialog && (
        <ConfirmImport
          dialog={dialog}
          error={error}
          busy={busy}
          change={requests.change}
          close={() => {
            if (!busy) {
              setDialog(null);
              setError('');
            }
          }}
        />
      )}
    </section>
  );
}
