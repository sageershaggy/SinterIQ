import { useEffect, useState, type FormEvent } from 'react';
import { Bell, CheckCircle2, Save, Send, Trash2, XCircle } from 'lucide-react';
import type { ProjectAlertSettings } from '../shared/alerts';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, DataTable, PageHelp, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './AlertSettings.css';
import './WorkspaceLists.css';

interface AlertChannelRow {
  key:
    | 'handoff_waiting'
    | 'deal_won'
    | 'deal_lost'
    | 'mailbox_paused'
    | 'call_starting'
    | 'callback_due';
  label: string;
  hint: string;
  ownerBellOnly?: boolean;
}

const channelRows: ReadonlyArray<AlertChannelRow> = [
  {
    key: 'handoff_waiting',
    label: 'Sales hand-off waiting over 2 working hours',
    hint: 'Bell goes to Managers and project Sales when a new hand-off passes the answer target.',
  },
  {
    key: 'deal_won',
    label: 'Deal marked Won',
    hint: 'Bell goes to Managers when a company deal is recorded as Won.',
  },
  {
    key: 'deal_lost',
    label: 'Deal marked Lost',
    hint: 'Bell goes to Managers when a company deal is recorded as Lost.',
  },
  {
    key: 'mailbox_paused',
    label: 'Mailbox paused automatically',
    hint: 'Bell goes to Managers when bounce-rate protection pauses a mailbox.',
  },
  {
    key: 'call_starting',
    label: 'Booked call starting in 15 minutes',
    hint: 'Goes to the call owner’s bell only, never to a webhook.',
    ownerBellOnly: true,
  },
  {
    key: 'callback_due',
    label: 'BDA callback due now',
    hint: 'Goes to the owner’s bell at 09:00 in working hours on the due date, never to a webhook.',
    ownerBellOnly: true,
  },
];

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
  const { readOnly, readOnlyTip } = useViewAs();
  const [projectId, setProjectId] = useState<number>(() => projects[0]?.id ?? 0);
  const [settings, setSettings] = useState<ProjectAlertSettings | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [onReply, setOnReply] = useState(true);
  const [onHotOpen, setOnHotOpen] = useState(true);
  const [onHighUpwork, setOnHighUpwork] = useState(true);
  const [minUpworkScore, setMinUpworkScore] = useState(75);
  const [bellFlags, setBellFlags] = useState<Record<AlertChannelRow['key'], boolean>>({
    handoff_waiting: true,
    deal_won: true,
    deal_lost: true,
    mailbox_paused: true,
    call_starting: true,
    callback_due: true,
  });
  const [webhookFlags, setWebhookFlags] = useState<Record<AlertChannelRow['key'], boolean>>({
    handoff_waiting: false,
    deal_won: false,
    deal_lost: false,
    mailbox_paused: false,
    call_starting: false,
    callback_due: false,
  });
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
        applySettings(data);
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
    setBellFlags({
      handoff_waiting: data.bell_handoff_waiting,
      deal_won: data.bell_deal_won,
      deal_lost: data.bell_deal_lost,
      mailbox_paused: data.bell_mailbox_paused,
      call_starting: data.bell_call_starting,
      callback_due: data.bell_callback_due,
    });
    setWebhookFlags({
      handoff_waiting: data.on_handoff_waiting,
      deal_won: data.on_deal_won,
      deal_lost: data.on_deal_lost,
      mailbox_paused: data.on_mailbox_paused,
      call_starting: data.on_call_starting,
      callback_due: data.on_callback_due,
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (readOnly || !projectId) return;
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
        bell_handoff_waiting: bellFlags.handoff_waiting,
        bell_deal_won: bellFlags.deal_won,
        bell_deal_lost: bellFlags.deal_lost,
        bell_mailbox_paused: bellFlags.mailbox_paused,
        bell_call_starting: bellFlags.call_starting,
        bell_callback_due: bellFlags.callback_due,
        on_handoff_waiting: webhookFlags.handoff_waiting,
        on_deal_won: webhookFlags.deal_won,
        on_deal_lost: webhookFlags.deal_lost,
        on_mailbox_paused: webhookFlags.mailbox_paused,
        on_call_starting: webhookFlags.call_starting,
        on_callback_due: webhookFlags.callback_due,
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
    if (readOnly || !projectId) return;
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
    if (readOnly || !projectId) return;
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
          <Badge value={!settings.has_webhook_url ? 'draft' : settings.enabled ? 'ready' : 'draft'}>
            {!settings.has_webhook_url ? 'Not set up' : settings.enabled ? 'Active' : 'Paused'}
          </Badge>
        )}
      </div>
      <p className="muted">
        Send instant Slack, Discord, or generic JSON webhook alerts and bell notifications per
        project for human email replies, repeat email opens (2+), high-winability Upwork signals,
        waiting Sales hand-offs, won and lost deals, automatic mailbox pauses, and bell-only call
        and callback reminders. Payloads include company or signal summaries and app links only —
        never personal contact emails or phone numbers.
      </p>
      <PageHelp id="settings:alerts" role="admin" compact />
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
                  disabled={!!busy || readOnly}
                  title={readOnly ? readOnlyTip : undefined}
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
                <label className="checkbox-label" title={readOnly ? readOnlyTip : undefined}>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    disabled={!!busy || readOnly}
                  />
                  <span>
                    <strong>Enable real-time alerts for this project</strong>
                    <small>Deliver events automatically whenever triggers fire.</small>
                  </span>
                </label>

                <label className="checkbox-label" title={readOnly ? readOnlyTip : undefined}>
                  <input
                    type="checkbox"
                    checked={onReply}
                    onChange={(e) => setOnReply(e.target.checked)}
                    disabled={!!busy || readOnly}
                  />
                  <span>
                    <strong>Human email replies</strong>
                    <small>
                      Fires on matched or linked replies; out-of-office auto-replies are excluded.
                    </small>
                  </span>
                </label>

                <label className="checkbox-label" title={readOnly ? readOnlyTip : undefined}>
                  <input
                    type="checkbox"
                    checked={onHotOpen}
                    onChange={(e) => setOnHotOpen(e.target.checked)}
                    disabled={!!busy || readOnly}
                  />
                  <span>
                    <strong>Hot repeat email opens (2+)</strong>
                    <small>Fires once per message when a prospect opens it a second time.</small>
                  </span>
                </label>

                <label className="checkbox-label" title={readOnly ? readOnlyTip : undefined}>
                  <input
                    type="checkbox"
                    checked={onHighUpwork}
                    onChange={(e) => setOnHighUpwork(e.target.checked)}
                    disabled={!!busy || readOnly}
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
                      disabled={!!busy || readOnly}
                    />
                  </label>
                )}
              </div>

              <DataTable
                className="workspace-list alert-settings-matrix"
                label="Bell and webhook event alerts"
                head={
                  <>
                    <th>Event</th>
                    <th>Bell</th>
                    <th>Webhook</th>
                  </>
                }
              >
                {channelRows.map((row) => (
                  <tr key={row.key}>
                    <td data-label="Event">
                      <div className="alert-settings-matrix-label">
                        <strong>{row.label}</strong>
                        <small>{row.hint}</small>
                      </div>
                    </td>
                    <td data-label="Bell">
                      <label
                        className="alert-settings-matrix-check"
                        title={readOnly ? readOnlyTip : undefined}
                      >
                        <input
                          type="checkbox"
                          aria-label={`${row.label} — Bell`}
                          checked={bellFlags[row.key]}
                          onChange={(e) =>
                            setBellFlags((prev) => ({ ...prev, [row.key]: e.target.checked }))
                          }
                          disabled={!!busy || readOnly}
                        />
                      </label>
                    </td>
                    <td data-label="Webhook">
                      {row.ownerBellOnly ? (
                        <span className="muted alert-settings-matrix-check">Bell only</span>
                      ) : (
                        <label
                          className="alert-settings-matrix-check"
                          title={readOnly ? readOnlyTip : undefined}
                        >
                          <input
                            type="checkbox"
                            aria-label={`${row.label} — Webhook`}
                            checked={webhookFlags[row.key]}
                            onChange={(e) =>
                              setWebhookFlags((prev) => ({ ...prev, [row.key]: e.target.checked }))
                            }
                            disabled={!!busy || readOnly}
                          />
                        </label>
                      )}
                    </td>
                  </tr>
                ))}
              </DataTable>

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
                <ActionWithTip id="settings.alerts_save">
                  <button
                    className="button primary"
                    disabled={!!busy || readOnly}
                    title={readOnly ? readOnlyTip : undefined}
                  >
                    {busy === 'save' ? (
                      <Spinner text="Saving…" />
                    ) : (
                      <>
                        <Save size={15} />
                        Save alert settings
                      </>
                    )}
                  </button>
                </ActionWithTip>
                <ActionWithTip id="settings.alerts_test">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!!busy || readOnly || !settings.has_webhook_url}
                    title={readOnly ? readOnlyTip : undefined}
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
                </ActionWithTip>
                {settings.has_webhook_url && (
                  <ActionWithTip id="settings.alerts_save">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={!!busy || readOnly}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => void clearWebhook()}
                    >
                      <Trash2 size={15} />
                      Remove webhook
                    </button>
                  </ActionWithTip>
                )}
              </div>
            </>
          )}
        </form>
      )}
    </section>
  );
}
