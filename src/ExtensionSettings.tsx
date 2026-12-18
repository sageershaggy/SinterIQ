import { ProjectChip } from './ProjectBadge';
import { useEffect, useState } from 'react';
import { Puzzle } from 'lucide-react';
import type { ExtensionUsageRow } from '../shared/extension-capture';
import type { Project } from '../shared/types';
import { api, safeHref } from './api';
import { pingExtension } from './extensionBridge';
import { Alert, NewBadge, Spinner } from './ui';
import './ExtensionSettings.css';

export function useExtensionInfo() {
  const [installed, setInstalled] = useState<boolean>();
  const [installLinks, setInstallLinks] = useState<{ enabled?: boolean; store_url: string; download_url: string }>();
  useEffect(() => {
    let active = true;
    void pingExtension().then((installed) => {
      if (active) setInstalled(installed);
    });
    void api<{ store_url: string; download_url: string }>('/account/extension')
      .then((links) => {
        if (active) setInstallLinks(links);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  return { installed, installLinks };
}

export function ExtensionSettings({ title }: { title?: string }) {
  const info = useExtensionInfo();
  return <ExtensionCard title={title} {...info} />;
}

export function ExtensionCard({
  title = 'Chrome extension',
  installed,
  installLinks,
}: ReturnType<typeof useExtensionInfo> & { title?: string }) {
  if (installLinks?.enabled === false) return null;
  const store = safeHref(installLinks?.store_url ?? '');
  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          <Puzzle size={19} /> {title} <NewBadge feature="extension" />
        </h2>
      </div>
      {installed === undefined ? (
        <Spinner text="Checking Chrome" />
      ) : installed ? (
        <p className="muted">
          Installed. Open a public job post, then choose Send to IMT from the Chrome toolbar.
        </p>
      ) : (
        <>
          <p className="muted">
            Save a public job post from Chrome after reviewing it in your signed-in workspace.
          </p>
          {store ? (
            <a className="button secondary" href={store} target="_blank" rel="noreferrer">
              Open Chrome Web Store
            </a>
          ) : (
            <>
              {installLinks?.download_url === '/dist-extension.zip' ? (
                <a className="button secondary" href={installLinks.download_url} download>
                  Download Chrome extension
                </a>
              ) : (
                <p className="muted">
                  Run <code>npm run build:extension</code> with this workspace's exact origin.
                </p>
              )}
              <p className="muted">
                Unzip the download if needed. At <code>chrome://extensions</code>, turn on Developer
                mode and use Load unpacked.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

export function ExtensionUsage({ projects }: { projects: Project[] }) {
  const [days, setDays] = useState('30');
  const [available, setAvailable] = useState(true);
  const [projectId, setProjectId] = useState('');
  const [rows, setRows] = useState<ExtensionUsageRow[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setRows(undefined);
    setError('');
    const query = new URLSearchParams({ days });
    if (projectId) query.set('project_id', projectId);
    void api<{ enabled?:boolean; rows: ExtensionUsageRow[] }>('/admin/extension/usage?' + query)
      .then(({ rows,enabled }) => {
        if (active) {
          setAvailable(enabled!==false);
          setRows(rows);
        }
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [days, projectId]);
  if (!available) return null;
  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          Chrome capture usage <NewBadge feature="extension-usage" />
        </h2>
      </div>
      <p className="muted">
        Counts reflect saves made from the Chrome capture screen. Accepted and qualified reflect
        current results.
      </p>
      <div className="form-actions extension-usage-filters">
        <label>
          Period
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
        </label>
        <label>
          Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">All projects</option>
            {projects.map(({ id, name, archived_at }) => (
              <option key={id} value={id}>
                {name}
                {archived_at ? ' (Archived)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <Alert>{error}</Alert>
      ) : !rows ? (
        <Spinner text="Loading usage" />
      ) : !rows.length ? (
        <p className="muted">No Chrome captures in this period.</p>
      ) : (
        <div className="extension-usage-table">
          <table>
            <thead>
              <tr>
                {[
                  'Team member',
                  'Project',
                  'Saved',
                  'Duplicate',
                  'Refused',
                  'Accepted',
                  'Qualified',
                ].map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.account_id + ':' + row.project_id}>
                  <th scope="row">{row.name}</th>
                  <td>{row.project_name ? <ProjectChip id={row.project_id} name={row.project_name} /> : 'Unavailable'}</td>
                  <td>{row.saved}</td>
                  <td>{row.duplicate}</td>
                  <td>{row.refused}</td>
                  <td>{row.accepted}</td>
                  <td>{row.qualified}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
