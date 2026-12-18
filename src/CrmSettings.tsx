import { useEffect, useState } from 'react';
import type { Project } from '../shared/types';
import type { RevenueTargetsResponse } from '../shared/revenue';
import { api, json } from './api';
import { ActionWithTip, Alert, PageHelp, Spinner } from './ui';
import { useViewAs } from './ViewAs';

function Targets({ project, manager }: { project: Project; manager: boolean }) {
  const [month, setMonth] = useState(''),
    [data, set] = useState<RevenueTargetsResponse>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false);
  const url = '/projects/' + project.id + '/scorecard/revenue-targets';
  const editable = manager && !project.archived_at;
  useEffect(() => {
    let live = true;
    set(undefined);
    setError('');
    setSaved(false);
    api<RevenueTargetsResponse>(url + (month ? '?month=' + month : ''))
      .then((d) => {
        if (live) set(d);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [month, url]);
  return (
    <>
      <label>
        Month
        <input
          type="month"
          disabled={busy}
          value={month || data?.month || ''}
          onChange={(e) => setMonth(e.target.value)}
        />
      </label>
      {error && <Alert>{error}</Alert>}
      {data ? (
        <form
          key={data.month}
          onChange={() => setSaved(false)}
          className="crm-line"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editable || busy) return;
            const form = new FormData(e.currentTarget);
            const targets = data.currencies.map((currency) => ({
              currency,
              amount: Number(form.get(currency)),
            }));
            setBusy(true);
            setError('');
            try {
              set(
                await api<RevenueTargetsResponse>(url, {
                  method: 'PUT',
                  body: json({ month: data.month, targets }),
                }),
              );
              setSaved(true);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {data.currencies.map((code) => (
            <label key={code}>
              {code}
              <input
                disabled={!editable || busy}
                name={code}
                type="number"
                min={0}
                max={10000000}
                defaultValue={data.targets.find((t) => t.currency === code)?.amount ?? 0}
              />
            </label>
          ))}
          {editable && (
            <ActionWithTip id="settings.targets_save">
              <button disabled={busy} className="button primary">
                Save targets
              </button>
            </ActionWithTip>
          )}
          {saved && <span role="status">Targets saved</span>}
        </form>
      ) : (
        !error && <Spinner />
      )}
    </>
  );
}
export function CrmSettings({ projects, manager }: { projects: Project[]; manager: boolean }) {
  const { readOnly } = useViewAs();
  const [id, setId] = useState<number>(),
    [enabled, setEnabled] = useState<boolean>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const project = projects.find((p) => p.id === id) ?? projects[0];
  const path = '/account/monday-summary';
  useEffect(() => {
    if (readOnly) return;
    let live = true;
    api<{ enabled: boolean }>(path)
      .then((d) => {
        if (live) setEnabled(d.enabled);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [readOnly]);
  return (
    <section className="crm-panel">
      <h2>Account</h2>
      <PageHelp id="settings:account" role={manager ? 'admin' : undefined} compact />
      {!readOnly && (
        <>
          <label className="crm-line">
            <input
              type="checkbox"
              checked={enabled ?? false}
              disabled={busy || readOnly || enabled === undefined}
              onChange={async (e) => {
                const next = e.target.checked;
                setBusy(true);
                setError('');
                try {
                  await api(path, { method: 'PUT', body: json({ enabled: next }) });
                  setEnabled(next);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            />
            Monday summary email
          </label>
          <p className="muted">Counts and links at 08:00 on Mondays in the workspace time zone.</p>
          {error && <Alert>{error}</Alert>}
        </>
      )}
      {project && (
        <details>
          <summary>Project · Targets</summary>
          <div className="crm-form">
            <label>
              Project
              <select value={project.id} onChange={(e) => setId(Number(e.target.value))}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <strong>Monthly revenue targets</strong>
            <Targets key={project.id} project={project} manager={manager && !readOnly} />
          </div>
        </details>
      )}
    </section>
  );
}
