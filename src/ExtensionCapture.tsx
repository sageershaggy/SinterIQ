import { useEffect, useState } from 'react';
import {
  Capture,
  type CaptureMode,
  type CaptureProject,
  type CaptureResult,
  type DuplicateLeadInfo,
} from './extensionCaptureForm';
import type { CapturedPost } from '../shared/extension-capture';
import { sourceFromUrl } from '../shared/signals';
import { api, json } from './api';
import { Alert, Brand, Spinner } from './ui';
import './ExtensionSettings.css';

const LAST_PROJECT_KEY = 'innovista_capture_project';
const SIGNAL_BOARD_SOURCES = new Set([
  'linkedin',
  'upwork',
  'indeed',
  'hn',
  'greenhouse',
  'lever',
  'ashby',
]);

function defaultModeForUrl(url: string): CaptureMode {
  return SIGNAL_BOARD_SOURCES.has(sourceFromUrl(url)) ? 'signal' : 'lead';
}

function defaultWebsiteForUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // ignore
  }
  return '';
}

function defaultCompanyName(title: string, url: string): string {
  const cleaned = title
    .replace(/\s*[|–—•·]\s*.*$/, '')
    .replace(/\s+-\s+(?:Home|Official Site|About|Careers|Jobs|Welcome).*$/i, '')
    .trim();
  if (cleaned && cleaned.length <= 100) return cleaned;
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const stem = host.split('.')[0] || '';
    if (stem) return stem.charAt(0).toUpperCase() + stem.slice(1);
  } catch {
    // ignore
  }
  return '';
}

function readStoredProjectId(): number | null {
  try {
    const raw = window.localStorage.getItem(LAST_PROJECT_KEY);
    const parsed = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function storeProjectId(projectId: number) {
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, String(projectId));
  } catch {
    // ignore storage errors
  }
}

export function ExtensionCapture({ claim }: { claim: () => Promise<CapturedPost | null> }) {
  const [post, setPost] = useState<CapturedPost | null>(null);
  const [projects, setProjects] = useState<CaptureProject[]>([]);
  const [projectId, setProjectId] = useState<string>('');
  const [mode, setMode] = useState<CaptureMode>('signal');
  const [companyName, setCompanyName] = useState('');
  const [companyWebsite, setCompanyWebsite] = useState('');
  const [duplicateLead, setDuplicateLead] = useState<DuplicateLeadInfo | null>(null);
  const [checkingDup, setCheckingDup] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CaptureResult>();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    Promise.all([claim(), api<CaptureProject[]>('/projects')])
      .then(([claimed, fetchedProjects]) => {
        if (!active) return;
        setPost(claimed);
        setProjects(fetchedProjects);
        const stored = readStoredProjectId();
        const validStored = stored && fetchedProjects.some((p) => p.id === stored);
        if (validStored) {
          setProjectId(String(stored));
        } else if (fetchedProjects.length === 1) {
          setProjectId(String(fetchedProjects[0].id));
        }
        if (claimed) {
          setMode(defaultModeForUrl(claimed.url));
          setCompanyName(defaultCompanyName(claimed.title, claimed.url));
          setCompanyWebsite(defaultWebsiteForUrl(claimed.url));
        }
      })
      .catch((err: Error) => {
        if (active) setLoadError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [claim, reload]);

  useEffect(() => {
    if (mode !== 'lead' || !projectId || (!companyName.trim() && !companyWebsite.trim())) {
      setDuplicateLead(null);
      setCheckingDup(false);
      return;
    }
    let active = true;
    setCheckingDup(true);
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        name: companyName.trim(),
        website: companyWebsite.trim(),
      });
      api<{ duplicate: boolean; lead: DuplicateLeadInfo | null }>(
        `/projects/${projectId}/leads/check-duplicate?${qs}`,
      )
        .then((res) => {
          if (active) setDuplicateLead(res.duplicate ? res.lead : null);
        })
        .catch(() => {
          if (active) setDuplicateLead(null);
        })
        .finally(() => {
          if (active) setCheckingDup(false);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, projectId, companyName, companyWebsite]);

  function handleProjectChange(nextId: string) {
    setProjectId(nextId);
    const num = Number(nextId);
    if (Number.isInteger(num) && num > 0) storeProjectId(num);
  }

  async function saveSignal(data: { url: string; title: string; text: string }) {
    if (busy) return;
    const project = projects.find(({ id }) => String(id) === projectId);
    if (!project) return;
    storeProjectId(project.id);
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ duplicate?: boolean }>(`/projects/${project.id}/signals`, {
        method: 'POST',
        headers: { 'X-Innovista-Capture': 'chrome' },
        body: json(data),
      });
      setResult({ kind: 'signal', project, duplicate: saved.duplicate === true });
      setPost(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The post could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function saveLead(qualify: boolean) {
    if (busy) return;
    const project = projects.find(({ id }) => String(id) === projectId);
    if (!project) return;
    storeProjectId(project.id);
    setBusy(true);
    setError('');
    try {
      const created = await api<{ id: number; name: string }>(`/projects/${project.id}/leads`, {
        method: 'POST',
        headers: { 'X-Innovista-Capture': 'chrome' },
        body: json({
          name: companyName.trim(),
          website: companyWebsite.trim(),
        }),
      });
      let qualifyWarning = '';
      if (qualify) {
        try {
          await api(`/projects/${project.id}/qualification-jobs`, {
            method: 'POST',
            body: json({ scope: 'ids', lead_ids: [created.id] }),
          });
        } catch (qErr) {
          qualifyWarning =
            qErr instanceof Error
              ? qErr.message
              : 'Lead saved, but qualification could not be started automatically.';
        }
      }
      setResult({
        kind: 'lead',
        project,
        duplicate: false,
        leadId: created.id,
        qualifyStarted: qualify && !qualifyWarning,
        qualifyWarning,
      });
      setPost(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The lead could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="extension-capture">
      <Brand />
      <section className="panel">
        <h1>{mode === 'lead' ? 'Save company as lead' : 'Review captured post'}</h1>
        {error && <Alert>{error}</Alert>}
        {loading ? (
          <Spinner text="Opening capture" />
        ) : loadError ? (
          <>
            <Alert>{loadError}</Alert>
            <button
              type="button"
              className="button"
              onClick={() => setReload((count) => count + 1)}
            >
              Retry loading projects
            </button>
          </>
        ) : (
          <Capture
            post={post}
            projects={projects}
            projectId={projectId}
            onProjectChange={handleProjectChange}
            mode={mode}
            onModeChange={setMode}
            companyName={companyName}
            onCompanyNameChange={setCompanyName}
            companyWebsite={companyWebsite}
            onCompanyWebsiteChange={setCompanyWebsite}
            duplicateLead={duplicateLead}
            checkingDup={checkingDup}
            result={result}
            busy={busy}
            onSaveSignal={saveSignal}
            onSaveLead={saveLead}
          />
        )}
      </section>
    </main>
  );
}
