import { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import type { View } from '../shared/ai-workers';
import {
  auditBlocked,
  auditFamilies,
  familyNames,
  maxAuditCompanies,
  repairStep,
  type AuditConfig,
  type AuditProgress,
} from '../shared/data-audit';
import { keptFor } from '../shared/weekly-keep';
import { api, ApiError, json } from './api';
import { BulkCounts, BulkProgress } from './BulkProgress';
import { formatCount } from './LeadLibrary';
import { ActionWithTip, Alert, InfoTip, Spinner } from './ui';
import { useViewAs } from './viewAsContext';
import { WorkerName, renderWeeklyKeepField } from './WorkerFields';

const path = '/settings/data-audit';

async function requestProgress(options: RequestInit) {
  const progress = await api<AuditProgress>(path, options);
  if (!Array.isArray(progress?.projects) || !Array.isArray(progress.stages))
    throw new Error('Incomplete audit progress');
  return progress;
}

export function DataAudit({ view }: { view?: View } = {}) {
  const { viewAs } = useViewAs();
  return viewAs ? null : <AuditCard view={view} />;
}

function AuditWorkers({
  view,
  data,
  saving,
  save,
}: {
  view: View;
  data: AuditProgress;
  saving: boolean;
  save: (config: AuditConfig) => Promise<boolean>;
}) {
  const [draft, edit] = useState<AuditConfig>();
  const config = draft ?? data.config;
  const workers = view.workers.filter((w) => w.kind !== 'computer' && w.state !== 'removing');
  const selected = workers.filter((w) => !config.workers || config.workers.includes(w.key));
  const keep = config.keep_weekly;
  const families = config.families ?? [...auditFamilies];
  const available = families.filter((family) =>
    selected.some((worker) => {
      if (worker.kind === 'agy') return family === 'claude' || family === 'gemini';
      return worker.kind === 'codex' ? family === 'codex' : family === 'claude';
    }),
  );
  const validPercent = (n?: number) => n !== undefined && Number.isInteger(n) && n >= 0 && n <= 90;
  const valid =
    families.length >= 2 &&
    selected.length > 0 &&
    selected.every((w) => validPercent(keptFor(keep, w.key)));
  function toggle(key: string, checked: boolean) {
    const keys = selected.map((w) => w.key);
    const next = checked ? [...keys, key] : keys.filter((k) => k !== key);
    edit({ ...config, workers: next.length === workers.length ? null : next });
  }
  async function submit() {
    if (!valid || !draft) return;
    const overrides = Object.fromEntries(
      Object.entries(keep.workers ?? {}).filter(
        ([key, n]) => workers.some((w) => w.key === key) && validPercent(n),
      ),
    );
    if (
      await save({
        families,
        workers: config.workers && selected.map((w) => w.key),
        keep_weekly: { ...keep, workers: overrides },
      })
    )
      edit(undefined);
  }
  return (
    <form
      className="bulk-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={saving}>
        <legend>Audit workers</legend>
        <div className="bulk-row">
          <span>Choose at least two reader families.</span>
          {auditFamilies.map((family) => (
            <label className="bulk-choice" key={family}>
              <input
                type="checkbox"
                checked={families.includes(family)}
                onChange={(e) =>
                  edit({
                    ...config,
                    families: auditFamilies.filter((f) =>
                      f === family ? e.target.checked : families.includes(f),
                    ),
                  })
                }
              />
              {familyNames[family]}
            </label>
          ))}
        </div>
        {workers.map((worker) => (
          <div className="bulk-row bulk-worker" key={worker.id}>
            <label className="bulk-choice">
              <input
                type="checkbox"
                checked={selected.includes(worker)}
                onChange={(e) => toggle(worker.key, e.target.checked)}
              />
              <WorkerName worker={worker} view={view} />
            </label>
            {selected.includes(worker) &&
              renderWeeklyKeepField({
                shown: worker,
                name: worker.name,
                project: data.project_id,
                percent: keptFor(keep, worker.key),
                onChange: (percent) =>
                  edit({
                    ...config,
                    keep_weekly: { ...keep, workers: { ...keep.workers, [worker.key]: percent } },
                  }),
              })}
          </div>
        ))}
        {!selected.length ? (
          <p>Choose at least one audit worker.</p>
        ) : (
          available.length < 2 && (
            <p>The audit waits until the selected workers can run two different families.</p>
          )
        )}
        <div className="bulk-row">
          <ActionWithTip id="settings.audit_workers">
            <button
              className="button secondary"
              type="submit"
              disabled={!draft || !valid || saving}
            >
              Save audit workers
            </button>
          </ActionWithTip>
          {draft && (
            <button type="button" className="button secondary" onClick={() => edit(undefined)}>
              Discard changes
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
}

function AuditCard({ view }: { view?: View }) {
  const [data, setData] = useState<AuditProgress>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const current = useRef(0);
  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    async function poll() {
      const id = ++current.current;
      try {
        const next = await requestProgress({ signal: controller.signal });
        if (id === current.current) {
          setData(next);
          setError('');
        }
      } catch {
        if (!controller.signal.aborted && id === current.current)
          setError('Could not refresh audit progress.');
      }
    }
    void poll();
    const timer = setInterval(poll, 5000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [saving]);
  async function save(body: object) {
    current.current++;
    setSaving(true);
    try {
      setData(
        await requestProgress({
          method: 'PUT',
          body: json(body),
        }),
      );
      setError('');
      return true;
    } catch (error) {
      setError(
        error instanceof ApiError ? error.message : 'Could not save the audit settings. Try again.',
      );
      return false;
    } finally {
      setSaving(false);
    }
  }
  const change = (running: boolean, at_once: number, project_id = data?.project_id) =>
    save({ running, at_once, project_id });
  const hasProject = data?.projects.some((p) => p.id === data.project_id);
  const blocked = !data?.running && (data?.bulk_running || error === auditBlocked);
  return (
    <section className="data-audit bulk-import bulk-entry" aria-labelledby="data-audit-heading">
      <div className="bulk-row bulk-between">
        <h3 id="data-audit-heading">
          Data audit <InfoTip id="settings.audit_review" label="About data audit results" />
        </h3>
        {data && (
          <div className="worker-row">
            <label>
              Project{' '}
              <select
                value={data.project_id}
                disabled={saving || data.running}
                onChange={(e) => void change(false, data.at_once, Number(e.target.value))}
              >
                {!hasProject && (
                  <option value={data.project_id} disabled>
                    Select an active project
                  </option>
                )}
                {data.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <InfoTip id="settings.audit_project" label="About audit projects" />
            <ActionWithTip id="settings.audit_limit">
              <label>
                Companies at a time{' '}
                <select
                  value={data.at_once}
                  disabled={saving}
                  onChange={(e) => void change(data.running, Number(e.target.value))}
                >
                  {Array.from({ length: maxAuditCompanies }, (_, i) => i + 1).map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </ActionWithTip>
            <ActionWithTip id={data.running ? 'settings.audit_pause' : 'settings.audit_start'}>
              <button
                type="button"
                className={data.running ? 'button secondary' : 'button primary'}
                disabled={saving || blocked || (!data.running && !hasProject)}
                onClick={() => void change(!data.running, data.at_once)}
              >
                {data.running ? 'Pause' : 'Start'}
              </button>
            </ActionWithTip>
            {blocked && (
              <span className="inline-notice" role="status">
                <Info size={16} aria-hidden="true" /> {auditBlocked}
              </span>
            )}
          </div>
        )}
      </div>
      {error && error !== auditBlocked && <Alert>{error}</Alert>}
      {!data && !error && <Spinner text="Loading data audit…" />}
      {data && (
        <>
          <p aria-live="polite">
            <strong>
              {data.running
                ? data.waiting && (!data.working || data.waiting.startsWith('Second reader'))
                  ? 'Waiting for a free worker'
                  : 'Running'
                : 'Paused'}
            </strong>{' '}
            · {data.position} · {formatCount(data.done)} of {formatCount(data.total)} done
          </p>
          <BulkProgress label="Companies audited" total={data.total} done={data.done} />
          <BulkCounts
            counts={[
              ['Total', data.total],
              ['Done', data.done],
              ['Pending', data.queued],
              ['Checked', data.checked],
              ['Held for BDA', data.held],
              ['Failed', data.failed],
              ['In progress now', data.working],
              ['Done today', data.today],
            ]}
          />
          {data.waiting && <p>{data.waiting}</p>}
          {data.running && data.done < data.total && (
            <p>
              {data.companies_per_hour === null
                ? 'Measuring speed'
                : data.companies_per_hour.toLocaleString('en-US', { maximumFractionDigits: 1 }) +
                  ' companies per hour'}{' '}
              ·{' '}
              {data.finish
                ? 'Estimated finish ' + new Date(data.finish).toLocaleString()
                : 'Finish time unknown'}{' '}
              <InfoTip id="settings.audit_pace" label="About the finish estimate" />
            </p>
          )}
          <h4>
            Progress by stage <InfoTip id="settings.audit_progress" label="About audit counts" />
          </h4>
          <ul className="bulk-pairs">
            {data.rechecks && (
              <li>
                <span>
                  {repairStep} <InfoTip id="settings.audit_rechecks" label="About re-checks" />
                </span>
                <strong>
                  {formatCount(data.rechecks.done)} done / {formatCount(data.rechecks.pending)}{' '}
                  pending
                </strong>
              </li>
            )}
            {data.stages.map((stage) => (
              <li key={stage.name}>
                <span>{stage.name}</span>
                <strong>
                  {formatCount(stage.done)} / {formatCount(stage.total)}
                </strong>
              </li>
            ))}
          </ul>
          {data.failed > 0 && <p>Failed companies are included in Held for BDA.</p>}
          {data.last_error && <p role="status">Last error · {data.last_error}</p>}
          {view && data.config && (
            <AuditWorkers
              view={view}
              data={data}
              saving={saving}
              save={(config) => save({ config })}
            />
          )}
        </>
      )}
    </section>
  );
}
