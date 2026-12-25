import { useEffect, useRef, useState } from 'react';
import {
  evenPercents,
  rescalePercents,
  type DailySharePercent,
  type DailyShareSettings,
  type DailyShareStatus,
} from '../shared/assign-rules';
import {
  draftFromFilter,
  filterFromDraft,
  storedCompanyFilterSchema,
  type CompanyFilterDraft,
} from '../shared/company-filter';
import { api, cancelRequest, endRequest, json, startRequest } from './api';
import { CompanyFilterBuilder } from './CompanyFilterBuilder';
import { useLeadFacetOptions } from './companyFilterLabels';
import { ActionWithTip, Alert, ListLoadError, Spinner } from './ui';

const schedule = {
  archived: 'Paused while archived',
  off: 'Off',
  today: 'Next run today at 08:00',
  tomorrow: 'Next run tomorrow at 08:00',
  top_up: 'Checking every minute until midnight',
};

function percentProblem(percents: DailySharePercent[]) {
  if (!percents.length) return '';
  if (percents.reduce((sum, p) => sum + p.percent, 0) !== 100) return 'Make it 100% to save.';
  if (percents.some(p => !Number.isInteger(p.percent) || p.percent < 1))
    return 'Give each person at least 1%.';
  return '';
}

/** The people in the daily share, each with a whole percentage while chosen. */
export function SharePeople({ people, percents, even, disabled, onChoose, onPercents }: {
  people: Array<{ id: number; name: string }>;
  percents: DailySharePercent[];
  even: boolean;
  disabled: boolean;
  onChoose: (id: number, on: boolean) => void;
  /** An empty list is an even split. */
  onPercents: (percents: DailySharePercent[]) => void;
}) {
  const problem = even ? '' : percentProblem(percents);
  return (
    <>
      <div className="daily-share-people">
        {!people.length && 'Add a BDA to this project first.'}
        {people.map(p => {
          const share = percents.find(item => item.account_id === p.id);
          return (
            <div key={p.id} className="daily-share-person">
              <label className="c3-check-item">
                <input type="checkbox" checked={!!share}
                  onChange={e => onChoose(p.id, e.target.checked)} />
                {p.name}
              </label>
              {share && (
                <span className="daily-share-percent">
                  <input type="number" min={1} max={100} step={1} required
                    aria-label={`Percent for ${p.name}`} value={share.percent || ''}
                    onChange={e => onPercents(percents.map(item =>
                      item === share ? { ...item, percent: Number(e.target.value) } : item))} />
                  %
                </span>
              )}
            </div>
          );
        })}
      </div>
      {percents.length > 0 && (
        <div className="daily-share-total">
          <span role="status" className={problem ? 'is-wrong' : undefined}>
            {`Total ${percents.reduce((sum, p) => sum + p.percent, 0)}%${problem && '. ' + problem}`}
          </span>
          <ActionWithTip id="assign_rules.split_evenly">
            <button type="button" className="c3-btn" disabled={disabled || even}
              onClick={() => onPercents([])}>Split evenly</button>
          </ActionWithTip>
        </div>
      )}
    </>
  );
}

export function DailyShare({ projectId, readOnly }: { projectId: number; readOnly: boolean }) {
  const path = `/projects/${projectId}/assignment-rules/daily-share`;
  const [rawData, setData] = useState<DailyShareStatus>();
  const [loadedPath, setLoadedPath] = useState('');
  const [draft, setDraft] = useState<DailyShareSettings>();
  const [groups, setGroups] = useState<CompanyFilterDraft>();
  const options = useLeadFacetOptions('/projects/' + projectId, 0);
  const [busy, setBusy] = useState(false);
  const [rawLoadError, setLoadError] = useState('');
  const [errorPath, setErrorPath] = useState('');
  const loadError = errorPath === path ? rawLoadError : '';
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const data = loadedPath === path ? rawData : undefined;
  const loadedRef = useRef(false);
  loadedRef.current = Boolean(data);
  const handledRetry = useRef(0);
  const prevPath = useRef(path);
  const activeReq = useRef<AbortController | null>(null);

  useEffect(() => {
    if (busy) return;
    let current = true;
    const pathChanged = prevPath.current !== path;
    if (pathChanged) {
      prevPath.current = path;
      setLoadError('');
      setErrorPath('');
    }
    async function refresh() {
      if (activeReq.current || !current) return;
      const controller = startRequest(activeReq);
      try {
        const latest = await api<DailyShareStatus>(path, { signal: controller.signal });
        if (current && activeReq.current === controller) {
          setData(latest);
          setLoadedPath(path);
          setLoadError('');
          setErrorPath('');
        }
      } catch (e) {
        if (current && !controller.signal.aborted && activeReq.current === controller) {
          setLoadError((e as Error).message);
          setErrorPath(path);
        }
      } finally {
        endRequest(activeReq, controller);
      }
    }
    if (pathChanged || !loadedRef.current || retryKey > handledRetry.current) {
      handledRetry.current = retryKey;
      void refresh();
    }
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => {
      current = false;
      cancelRequest(activeReq);
      window.clearInterval(timer);
    };
  }, [path, busy, retryKey]);

  if (!data)
    return loadError ? (
      <ListLoadError
        what="daily share"
        error={loadError}
        onRetry={() => {
          setLoadError('');
          setRetryKey((n) => n + 1);
        }}
      />
    ) : (
      <Spinner text="Loading daily share…" />
    );

  const { settings, people, ready, today, total } = data;
  const active = people.map(p => p.id);
  const form = draft ?? {
    ...settings, percentages: rescalePercents(settings.percentages, active),
  };
  const selected = active.filter(id => form.account_ids.includes(id));
  const someoneLeft = settings.account_ids.some(id => !active.includes(id));
  const even = !form.percentages.length;
  const evenly = evenPercents(selected.length);
  const percents = selected.map((account_id, index) => ({
    account_id,
    percent: even
      ? evenly[index]
      : (form.percentages.find(p => p.account_id === account_id)?.percent ?? 0),
  }));
  const percentTotal = percents.reduce((sum, p) => sum + p.percent, 0);
  const problem = even ? '' : percentProblem(percents);
  // An unreadable saved filter goes back as it is, so saving fails instead of sharing everything.
  const saved = storedCompanyFilterSchema.nullable().safeParse(settings.filter);
  const counts = [...today];
  for (const person of people) {
    if (settings.account_ids.includes(person.id) && !today.some(p => p.id === person.id))
      counts.push({ ...person, count: 0 });
  }
  const remaining = Math.max(0, settings.daily_limit - total);
  const locked = readOnly || busy;

  function change(values: Partial<DailyShareSettings>) {
    setDraft({ ...form, ...values });
    setNotice('');
  }

  function choose(id: number, on: boolean) {
    change({
      account_ids: on ? [...selected, id] : selected.filter(other => other !== id),
      percentages: even ? [] : on
        ? [...percents, { account_id: id, percent: Math.max(0, 100 - percentTotal) }]
        : percents.filter(p => p.account_id !== id),
    });
  }

  async function submit(run: boolean) {
    if (locked) return;
    const built = groups ? filterFromDraft(groups, true) : { filter: settings.filter, error: '' };
    if (!run && built.error) return setError(built.error);
    if (run && !window.confirm(
      `Give out the rest of today’s share now? Up to ${remaining} companies can be assigned.`,
    )) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await api<DailyShareStatus & { assigned?: number }>(
        run ? path + '/run' : path,
        run
          ? { method: 'POST', body: json({ confirm: true, up_to: remaining }) }
          : { method: 'PUT', body: json({
              ...form,
              account_ids: selected,
              percentages: even ? [] : percents,
              filter: built.filter,
            }) },
      );
      setData(result);
      setLoadedPath(path);
      setLoadError('');
      setDraft(undefined);
      setGroups(undefined);
      setNotice(!run ? 'Daily share saved.' : result.assigned
        ? `Assigned ${result.assigned} now.` : 'No companies were assigned.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="c3-panel" onSubmit={e => { e.preventDefault(); void submit(false); }}>
      {loadError && (
        <ListLoadError
          what="daily share"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      <div className="c3-preview-head">
        <div>
          <h3>Daily share</h3>
          <p className="c3-subtitle">Share checked companies from 08:00 each day. Qualified first, then Needs review.</p>
        </div>
        <label className="c3-switch">
          <input type="checkbox" checked={form.enabled} disabled={locked}
            onChange={e => change({ enabled: e.target.checked })} />
          Enable daily share
        </label>
      </div>
      <div className="c3-form-grid">
        <label className="c3-field">
          Companies per day in total
          <input type="number" min={1} max={1000} required disabled={locked}
            value={form.daily_limit || ''} onChange={e => change({ daily_limit: Number(e.target.value) })} />
        </label>
        <label className="c3-field">
          Country (optional)
          <input type="text" maxLength={120} placeholder="All countries" disabled={locked}
            value={form.country} onChange={e => change({ country: e.target.value })} />
        </label>
        <fieldset className="c3-field c3-field-wide" disabled={locked}>
          <legend>Share between BDAs</legend>
          <SharePeople people={people} percents={percents} even={even} disabled={locked}
            onChoose={choose} onPercents={percentages => change({ percentages })} />
        </fieldset>
      </div>
      {someoneLeft && selected.length > 0 && (
        <p className="c3-muted">Someone you chose is no longer available. The others share their part.</p>
      )}
      <CompanyFilterBuilder
        title="Only share companies that match (optional)"
        value={groups ?? draftFromFilter(saved.data ?? null)}
        onChange={value => { setGroups(value); change({}); }}
        options={options}
        stored
        disabled={locked}
      />
      {!saved.success && !groups && <Alert>The saved filter can no longer be read, so nothing is shared. Set it again.</Alert>}
      {form.enabled && !selected.length && <Alert>Choose an active BDA to start sharing.</Alert>}
      <div className="c3-test-result">
        <strong>Today · {total} of {settings.daily_limit} assigned</strong>
        {counts.length > 0 && <div>{counts.map(p => `${p.name} (${p.count})`).join(' · ')}</div>}
        <div>Ready · {ready.qualified} Qualified · {ready.review} Needs review</div>
        <div>{schedule[data.next]} · {data.time_zone}</div>
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="c3-form-actions">
        <ActionWithTip id="assign_rules.save_daily">
          <button type="submit" className="c3-btn c3-btn-primary"
            disabled={locked || !draft || !!problem || (form.enabled && !selected.length)}>Save daily share</button>
        </ActionWithTip>
        <ActionWithTip id="assign_rules.run_daily">
          <button type="button" className="c3-btn" onClick={() => void submit(true)}
            disabled={locked || !!draft || !settings.enabled || !selected.length || !remaining}>
            Give out today's share now
          </button>
        </ActionWithTip>
        {draft && <span className="c3-muted">Counts and schedule use the saved settings.</span>}
        {notice && <span role="status">{notice}</span>}
      </div>
    </form>
  );
}
