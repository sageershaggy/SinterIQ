import { useEffect, useState, type FormEvent } from 'react';
import { Bell, CheckCircle2, Save, Send, Trash2, XCircle } from 'lucide-react';
import type { ProjectAlertSettings } from '../shared/alerts';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { Alert, Badge, Spinner } from './ui';
import './AlertSettings.css';

const notACredential = {
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

/**
 * Settings -> Real-time alert webhooks (per-project Slack / Discord / JSON).
 * Administrator-only; webhook URLs are stored encrypted at rest and never returned in full.
 */
export function AlertSettings({
  projects,
  notify,
}: {
  projects: Project[];
  notify: (message: string) => void;
}) {
  const [projectId, setProjectId] = useState<number>(() => projects[0]?.id ?? 0);
  const [settings, setSettings] = useState<ProjectAlertSettings | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [onReply, setOnReply] = useState(true);
  const [onHotOpen, setOnHotOpen] = useState(true);
  const [onHighUpwork, setOnHighUpwork] = useState(true);
  const [minUpworkScore, setMinUpworkScore] = useState(75);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!projects.length) return;
    if (!projects.some((p) => p.id === projectId)) {
      setProjectId(projects[0].id);
    }
  }, [projects, projectId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setError('');
    setSettings(null);
    api<ProjectAlertSettings>('/projects/' + projectId + '/alerts')
      .then((data) => {
        if (cancelled) return;
        setSettings(data);
        setWebhookUrl('');
        setEnabled(data.enabled);
        setOnReply(data.on_reply);
        setOnHotOpen(data.on_hot_open);
        setOnHighUpwork(data.on_high_upwork);
        setMinUpworkScore(data.min_upwork_score);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  function applySettings(data: ProjectAlertSettings) {
    setSettings(data);
    setWebhookUrl('');
    setEnabled(data.enabled);
    setOnReply(data.on_reply);
    setOnHotOpen(data.on_hot_open);
    setOnHighUpwork(data.on_high_upwork);
    setMinUpworkScore(data.min_upwork_score);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!projectId) return;
    setBusy('save');
    setError('');
    try {
      const safeScore = Number.isFinite(minUpworkScore) ? minUpworkScore : 75;
      const payload: Record<string, unknown> = {
        enabled,
        on_reply: onReply,
        on_hot_open: onHotOpen,
        on_high_upwork: onHighUpwork,
        min_upwork_score: Math.max(0, Math.min(100, Math.round(safeScore))),
      };
      if (webhookUrl.trim()) payload.webhook_url = webhookUrl.trim();
      const saved = await api<ProjectAlertSettings>('/projects/' + projectId + '/alerts', {
        method: 'PUT',
        body: json(payload),
      });
      applySettings(saved);
      notify('Real-time alert settings saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function sendTest() {
    if (!projectId) return;
    setBusy('test');
    setError('');
    try {
      const result = await api<{ ok: boolean; settings: ProjectAlertSettings }>(
        '/projects/' + projectId + '/alerts/test',
        { method: 'POST', body: json({}) },
      );
      applySettings(result.settings);
      notify('Test alert delivered to webhook.');
    } catch (err) {
      setError((err as Error).message);
      const refreshed = await api<ProjectAlertSettings>('/projects/' + projectId + '/alerts').catch(
        () => null,
      );
      if (refreshed) applySettings(refreshed);
    } finally {
      setBusy('');
    }
  }

  async function clearWebhook() {
    if (!projectId) return;
    setBusy('clear');
    setError('');
    try {
      const saved = await api<ProjectAlertSettings>('/projects/' + projectId + '/alerts', {
        method: 'PUT',
        body: json({ clear_webhook_url: true }),
      });
      applySettings(saved);
      notify('Alert webhook removed.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="panel alert-settings">
      <div className="section-title">
        <h2>
          <Bell size={20} />
          Real-time alert webhooks
        </h2>
        {settings && (
          <Badge
            value={
              !settings.has_webhook_url
                ? 'draft'
                : settings.enabled
                  ? 'ready'
                  : 'draft'
            }
          >
            {!settings.has_webhook_url
              ? 'Not set up'
              : settings.enabled
                ? 'Active'
                : 'Paused'}
          </Badge>
        )}
      </div>
      <p className="muted">
        Push instant Slack, Discord or generic JSON alerts per project on human email replies,
        repeat email opens (2+), and high-winability Upwork signals. Payloads include company or
        signal summaries and app links only — never personal contact emails or phone numbers.
      </p>
      {error && <Alert>{error}</Alert>}
      {!projects.length ? (
        <p className="muted">Create a project first to configure alert webhooks.</p>
      ) : (
        <form className="form-stack" onSubmit={save} autoComplete="off">
          <label>
            Project
            <select
              value={projectId}
              onChange={(e) => setProjectId(Number(e.target.value))}
              disabled={!!busy}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {!settings ? (
            <Spinner text="Loading alert settings…" />
          ) : (
            <>
              <label>
                HTTPS webhook URL
                <input
                  type="password"
                  name="project-alert-webhook-url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  maxLength={2000}
                  autoComplete="new-password"
                  spellCheck={false}
                  {...notACredential}
                  placeholder={
                    settings.has_webhook_url
                      ? settings.webhook_preview + ' · paste a new URL to replace'
                      : 'https://hooks.slack.com/services/…'
                  }
                />
                <small className="alert-settings-hint">
                  {settings.has_webhook_url
                    ? 'Saved encrypted at rest (' +
                      settings.webhook_preview +
                      '). Leave blank to keep the current endpoint.'
                    : 'Must be a public HTTPS URL. Redirects are never followed.'}
                </small>
              </label>

              <div className="alert-settings-toggles">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    disabled={!!busy}
                  />
                  <span>
                    <strong>Enable real-time alerts for this project</strong>
                    <small>Deliver events automatically whenever triggers fire.</small>
                  </span>
                </label>

                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={onReply}
                    onChange={(e) => setOnReply(e.target.checked)}
                    disabled={!!busy}
                  />
                  <span>
                    <strong>Human email replies</strong>
                    <small>Fires on matched or linked replies; out-of-office auto-replies are excluded.</small>
                  </span>
                </label>

                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={onHotOpen}
                    onChange={(e) => setOnHotOpen(e.target.checked)}
                    disabled={!!busy}
                  />
                  <span>
                    <strong>Hot repeat email opens (2+)</strong>
                    <small>Fires once per message when a prospect opens it a second time.</small>
                  </span>
                </label>

                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={onHighUpwork}
                    onChange={(e) => setOnHighUpwork(e.target.checked)}
                    disabled={!!busy}
                  />
                  <span>
                    <strong>High-winability Upwork signals</strong>
                    <small>Fires when a fresh Upwork job meets the minimum winability score.</small>
                  </span>
                </label>

                {onHighUpwork && (
                  <label className="alert-settings-score">
                    Minimum Upwork winability score (0–100)
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={Number.isFinite(minUpworkScore) ? minUpworkScore : ''}
                      onChange={(e) =>
                        setMinUpworkScore(
                          e.target.value === '' ? Number.NaN : Number(e.target.value),
                        )
                      }
                      disabled={!!busy}
                    />
                  </label>
                )}
              </div>

              {(settings.last_sent_at || settings.last_error) && (
                <div
                  className={
                    'alert-settings-status' + (settings.last_error ? ' is-error' : ' is-ok')
                  }
                  aria-live="polite"
                >
                  {settings.last_error ? (
                    <>
                      <XCircle size={15} />
                      <span>Last delivery failed: {settings.last_error}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={15} />
                      <span>
                        Last alert delivered {new Date(settings.last_sent_at!).toLocaleString()}
                      </span>
                    </>
                  )}
                </div>
              )}

              <div className="form-actions">
                <button className="button primary" disabled={!!busy}>
                  {busy === 'save' ? (
                    <Spinner text="Saving…" />
                  ) : (
                    <>
                      <Save size={15} />
                      Save alert settings
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={!!busy || !settings.has_webhook_url}
                  onClick={() => void sendTest()}
                >
                  {busy === 'test' ? (
                    <Spinner text="Sending…" />
                  ) : (
                    <>
                      <Send size={15} />
                      Send test
                    </>
                  )}
                </button>
                {settings.has_webhook_url && (
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!!busy}
                    onClick={() => void clearWebhook()}
                  >
                    <Trash2 size={15} />
                    Remove webhook
                  </button>
                )}
              </div>
            </>
          )}
        </form>
      )}
    </section>
  );
}
