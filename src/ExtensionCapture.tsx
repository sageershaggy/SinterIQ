import { useEffect, useState, type FormEvent } from 'react';
import { Capture, type CaptureResult, type CaptureProject } from './extensionCaptureForm';
import type { CapturedPost } from '../shared/extension-capture';
import { api, json } from './api';
import { Alert, Brand, Spinner } from './ui';
import './ExtensionSettings.css';

export function ExtensionCapture({ claim }: { claim: () => Promise<CapturedPost | null> }) {
  const [post, setPost] = useState<CapturedPost | null>(null);
  const [projects, setProjects] = useState<CaptureProject[]>([]);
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
      .then(([post, projects]) => {
        if (active) {
          setPost(post);
          setProjects(projects);
        }
      })
      .catch((error: Error) => {
        if (active) setLoadError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [claim, reload]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const project = projects.find(({ id }) => String(id) === form.get('project'));
    if (!project) return;
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ duplicate?: boolean }>(`/projects/${project.id}/signals`, {
        method: 'POST',
        headers: { 'X-Innovista-Capture': 'chrome' },
        body: json({ url: form.get('url'), title: form.get('title'), text: form.get('text') }),
      });
      setResult({ project, duplicate: saved.duplicate === true });
      setPost(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The post could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="extension-capture">
      <Brand />
      <section className="panel">
        <h1>Review captured post</h1>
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
          <Capture post={post} projects={projects} result={result} busy={busy} save={save} />
        )}
      </section>
    </main>
  );
}
