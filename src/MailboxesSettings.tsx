import { ProjectChip } from './ProjectBadge';
import { InfoTip, TipButton } from './ui/InfoTip';
import { useCallback, useEffect, useId, useState, type CSSProperties, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Info,
  Mail,
  Minus,
  Pause,
  Pencil,
  Plus,
  Power,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DnsState,
  MailboxBouncePublic,
  MailboxDnsPublic,
  MailboxPublic,
  SendingCheck,
} from '../shared/mailbox';
import {
  BOUNCE_MIN_SAMPLE_MAX,
  BOUNCE_MIN_SAMPLE_MIN,
  BOUNCE_PAUSE_PERCENT_MAX,
  BOUNCE_PAUSE_PERCENT_MIN,
  BOUNCE_RECENT_LIMIT_MAX,
  BOUNCE_RECENT_LIMIT_MIN,
  BOUNCE_RECENT_WINDOW_MAX,
  BOUNCE_RECENT_WINDOW_MIN,
  BOUNCE_WINDOW_DAYS_MAX,
  BOUNCE_WINDOW_DAYS_MIN,
  COOLDOWN_HOURS_MAX,
  REPEAT_WINDOW_DAYS_MAX,
  RESTART_STEPS_MAX,
  validRestartSteps,
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  DEFAULT_SENDING_POLICY,
  EMAIL_RANGE_MAX,
  EMAIL_RANGE_MIN,
  EMAIL_TARGET_MAX,
  EMAIL_TARGET_MIN,
  RAMP_CAP_MAX,
  RAMP_CAP_MIN,
  WARMUP_DAYS_MAX,
  WARMUP_DAYS_MIN,
  type SendingPolicy,
} from '../shared/sending-policy';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, ListLoadError, Modal, PageHelp, Spinner } from './ui';
import { MailboxSettings } from './MailboxSettings';
import './BrandPanel.css';
import './MailboxesSettings.css';

const commonTimeZones = [
  'Asia/Dubai',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Riyadh',
  'UTC',
];

export function mailboxStatusBadge(mb: MailboxPublic): { value: string; label: string } {
  if (!mb.active) return { value: 'blocked', label: 'Off' };
  if (mb.cooldown_until) return { value: 'blocked', label: 'Cooling down' };
  if (mb.paused) return { value: 'blocked', label: 'Paused' };
  if (mb.dns.spf === 'fail' || mb.dns.dkim === 'fail' || mb.dns.dmarc === 'fail')
    return { value: 'blocked', label: 'DNS issue' };
  if (mb.incoming.enabled && mb.incoming.last_error)
    return { value: 'blocked', label: 'Needs attention' };
  if (mb.configured) return { value: 'ready', label: mb.restart ? 'Restarting' : 'Ready' };
  return { value: 'draft', label: 'Not configured' };
}

function DnsPill({ label, state }: { label: string; state: DnsState }) {
  if (state === 'pass') {
    return (
      <span className="dns-pill is-ok">
        <Check size={12} />
        {label}
      </span>
    );
  }
  if (state === 'fail') {
    return (
      <span className="dns-pill is-bad">
        <X size={12} />
        {label}
      </span>
    );
  }
  return (
    <span className="dns-pill is-unknown" title="Not checked">
      {label} · Not checked
    </span>
  );
}

export function MailboxDnsPills({ dns }: { dns: MailboxDnsPublic }) {
  const hasFail = dns.spf === 'fail' || dns.dkim === 'fail' || dns.dmarc === 'fail';
  return (
    <div className="dns-health-cell">
      <div className="dns-badges">
        <DnsPill label="SPF" state={dns.spf} />
        <DnsPill label="DKIM" state={dns.dkim} />
        <div className="dns-pill-stack">
          <DnsPill label="DMARC" state={dns.dmarc} />
          {dns.dmarc === 'pass' && dns.dmarc_policy === 'none' && (
            <small className="dns-pill-note">Monitoring only</small>
          )}
        </div>
      </div>
      {hasFail && (
        <small className="dns-pill-note is-bad">
          Fix the record at your domain host, then check again.
        </small>
      )}
    </div>
  );
}

export function MailboxBounceCell({
  bounce,
  threshold = 2,
}: {
  bounce: MailboxBouncePublic;
  threshold?: number;
}) {
  if (!bounce.enough_sample) {
    return <span className="muted">Too few sends yet</span>;
  }
  const text = bounce.rate_percent.toFixed(1) + '%';
  if (bounce.rate_percent > threshold) {
    return (
      <span className="bounce-chip is-warn">
        <AlertTriangle size={12} />
        {text}
      </span>
    );
  }
  return <span className="muted mailboxes-bounce-value">{text}</span>;
}

export function MailboxPausedNotice({
  mailbox,
  busy,
  onResume,
  onKeepPaused,
}: {
  mailbox: MailboxPublic;
  busy: boolean;
  onResume: () => void;
  onKeepPaused: () => void;
}) {
  if (mailbox.restart) {
    return (
      <div className="mailbox-paused-row">
        <strong>Restarting at {mailbox.restart.percent}% ({mailbox.effective_cap} a day)</strong>
        <small>{mailbox.restart.detail}</small>
      </div>
    );
  }
  if (!mailbox.paused) return null;
  let chipText: string;
  if (mailbox.cooldown_until) {
    chipText = 'Cooling down until ' + new Date(mailbox.cooldown_until).toLocaleString();
  } else if (mailbox.paused.reason === 'BOUNCE_REPEAT') {
    chipText = mailbox.paused.detail;
  } else if (mailbox.paused.reason === 'BOUNCE_RATE') {
    if (mailbox.bounce.sent > 0) {
      chipText = `Paused automatically: ${mailbox.bounce.rate_percent.toFixed(1)}% bounced (${mailbox.bounce.bounced} of ${mailbox.bounce.sent})`;
    } else if (mailbox.paused.detail) {
      chipText = `Paused automatically: ${mailbox.paused.detail}`;
    } else {
      chipText = 'Paused automatically';
    }
  } else if (mailbox.paused.reason === 'BOUNCE_RECENT') {
    chipText = `Paused automatically: ${mailbox.paused.detail}`;
  } else if (mailbox.paused.reason === 'MANUAL') {
    chipText = 'Paused manually';
  } else {
    chipText = mailbox.paused.detail ? `Paused: ${mailbox.paused.detail}` : 'Paused';
  }
  return (
    <div className="mailbox-paused-row">
      <span className="bounce-chip is-warn">
        <AlertTriangle size={12} />
        {chipText}
      </span>
      {mailbox.cooldown_until && <small>{mailbox.paused.detail}</small>}
      <ActionWithTip id="mailbox.resume">
        <button
          type="button"
          className="text-button mailbox-resume-link"
          disabled={busy}
          onClick={onResume}
        >
          {mailbox.cooldown_until ? 'Resume now' : 'Resume'}
        </button>
      </ActionWithTip>
      {mailbox.cooldown_until && (
        <ActionWithTip id="mailbox.keep_paused">
          <button
            type="button"
            className="text-button mailbox-resume-link"
            disabled={busy}
            onClick={onKeepPaused}
          >
            Keep paused
          </button>
        </ActionWithTip>
      )}
    </div>
  );
}

export function MailboxCapStepper({
  mailbox,
  disabled,
  onStep,
}: {
  mailbox: MailboxPublic;
  disabled: boolean;
  onStep: (nextCap: number) => void;
}) {
  return (
    <div className="mailboxes-cap-cell">
      <div
        className="cap-stepper"
        role="group"
        aria-label={'Daily cap for ' + (mailbox.from_email || 'mailbox #' + mailbox.id)}
      >
        <button
          type="button"
          aria-label="Decrease daily cap"
          disabled={disabled || mailbox.daily_cap <= DAILY_CAP_MIN}
          onClick={() => onStep(Math.max(DAILY_CAP_MIN, mailbox.daily_cap - 5))}
        >
          <Minus size={13} />
        </button>
        <span className="cap-stepper-value">{mailbox.daily_cap}</span>
        <button
          type="button"
          aria-label="Increase daily cap"
          disabled={disabled || mailbox.daily_cap >= DAILY_CAP_MAX}
          onClick={() => onStep(Math.min(DAILY_CAP_MAX, mailbox.daily_cap + 5))}
        >
          <Plus size={13} />
        </button>
      </div>
      {mailbox.warmup.state === 'warming' && (
        <small className="mailboxes-cap-note">
          Target {mailbox.daily_cap}. Limited to {mailbox.effective_cap} while warming.
        </small>
      )}
    </div>
  );
}

function SendingRulesCard({
  notify,
  onSaved,
  onPolicyLoaded,
}: {
  notify: (message: string) => void;
  onSaved: () => void;
  onPolicyLoaded?: (policy: SendingPolicy) => void;
}) {
  const tzListId = useId();
  const [policy, setPolicy] = useState<SendingPolicy>(DEFAULT_SENDING_POLICY);
  const [restartSteps, setRestartSteps] = useState(DEFAULT_SENDING_POLICY.restart_steps.join(', '));
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<SendingPolicy>('/settings/sending')
      .then((data) => {
        if (!cancelled) {
          setPolicy(data);
          setRestartSteps(data.restart_steps.join(', '));
          onPolicyLoaded?.(data);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onPolicyLoaded]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const steps = restartSteps.split(',').map((s) => Number(s.trim()));
    if (!validRestartSteps(steps)) {
      setError(`Enter 2 to ${RESTART_STEPS_MAX} increasing whole percentages, ending at 100.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await api<SendingPolicy>('/settings/sending', {
        method: 'PUT',
        body: json({
          revision: policy.revision,
          timezone: policy.timezone.trim(),
          warmup_days: policy.warmup_days,
          warmup_ramp: policy.warmup_ramp,
          default_daily_cap: policy.default_daily_cap,
          bounce_pause_percent: policy.bounce_pause_percent,
          bounce_min_sample: policy.bounce_min_sample,
          bounce_window_days: policy.bounce_window_days,
          bounce_recent_limit: policy.bounce_recent_limit,
          bounce_recent_window: policy.bounce_recent_window,
          cooldown_hours: policy.cooldown_hours,
          repeat_pause_days: policy.repeat_pause_days,
          restart_steps: steps,
          email_target: policy.email_target,
          email_range: policy.email_range,
        }),
      });
      setPolicy(saved);
      onPolicyLoaded?.(saved);
      notify('Sending rules saved.');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function updateRampCap(index: number, cap: number) {
    setPolicy((current) => ({
      ...current,
      warmup_ramp: current.warmup_ramp.map((step, i) => (i === index ? { ...step, cap } : step)),
    }));
  }

  function addRampWeek() {
    setPolicy((current) => {
      const last = current.warmup_ramp[current.warmup_ramp.length - 1];
      const nextWeek = (last?.week ?? 0) + 1;
      const nextCap = Math.min(RAMP_CAP_MAX, (last?.cap ?? 10) + 5);
      return {
        ...current,
        warmup_ramp: [...current.warmup_ramp, { week: nextWeek, cap: nextCap }],
      };
    });
  }

  function removeRampWeek(index: number) {
    setPolicy((current) => {
      if (current.warmup_ramp.length <= 1) return current;
      const next = current.warmup_ramp
        .filter((_, i) => i !== index)
        .map((step, i) => ({ ...step, week: i + 1 }));
      return { ...current, warmup_ramp: next };
    });
  }

  return (
    <section className="panel sending-rules-panel" aria-label="Sending rules">
      <div className="section-title">
        <h2>
          <SlidersHorizontal size={19} />
          Sending rules
        </h2>
      </div>
      <p className="muted">Mailboxes that are warming send no more than the weekly limit.</p>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading sending rules…" />
      ) : (
        <form className="form-stack" onSubmit={(e) => void save(e)}>
          <div className="form-grid">
            <label>
              Workspace timezone
              <input
                value={policy.timezone}
                list={tzListId}
                maxLength={100}
                required
                disabled={busy}
                onChange={(e) => setPolicy((cur) => ({ ...cur, timezone: e.target.value }))}
              />
              <datalist id={tzListId}>
                {commonTimeZones.map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </label>
            <label>
              Warm-up length (days)
              <input
                type="number"
                min={WARMUP_DAYS_MIN}
                max={WARMUP_DAYS_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.warmup_days}
                onChange={(e) =>
                  setPolicy((cur) => ({ ...cur, warmup_days: Number(e.target.value) || 0 }))
                }
              />
            </label>
          </div>
          <div className="sending-ramp-block">
            <div className="sending-ramp-head">
              <span className="sending-ramp-label">Weekly ramp</span>
              <TipButton
                tip="Add another week to the sending plan."
                type="button"
                className="text-button"
                disabled={busy || policy.warmup_ramp.length >= 13}
                onClick={addRampWeek}
              >
                <Plus size={13} />
                Add week
              </TipButton>
            </div>
            <div className="sending-ramp-grid">
              {policy.warmup_ramp.map((step, index) => (
                <div className="sending-ramp-row" key={step.week}>
                  <label>
                    Week {step.week}
                    <input
                      type="number"
                      min={RAMP_CAP_MIN}
                      max={RAMP_CAP_MAX}
                      step={1}
                      required
                      disabled={busy}
                      value={step.cap}
                      onChange={(e) => updateRampCap(index, Number(e.target.value) || 0)}
                    />
                  </label>
                  {policy.warmup_ramp.length > 1 && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'Remove week ' + step.week}
                      disabled={busy}
                      onClick={() => removeRampWeek(index)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className="form-grid sending-bounce-grid">
            <label>
              Auto-pause bounce rate (%)
              <input
                type="number"
                min={BOUNCE_PAUSE_PERCENT_MIN}
                max={BOUNCE_PAUSE_PERCENT_MAX}
                step={0.1}
                required
                disabled={busy}
                value={policy.bounce_pause_percent}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    bounce_pause_percent: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
            <label>
              Minimum sends before pausing
              <input
                type="number"
                min={BOUNCE_MIN_SAMPLE_MIN}
                max={BOUNCE_MIN_SAMPLE_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.bounce_min_sample}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    bounce_min_sample: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
            <label>
              Bounce window (days)
              <input
                type="number"
                min={BOUNCE_WINDOW_DAYS_MIN}
                max={BOUNCE_WINDOW_DAYS_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.bounce_window_days}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    bounce_window_days: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
          </div>
          <div className="form-grid sending-bounce-grid">
            <label>
              <span>
                Also pause after this many bounces <InfoTip id="mailbox.recent_bounces" />
              </span>
              <input
                type="number"
                min={BOUNCE_RECENT_LIMIT_MIN}
                max={Math.min(BOUNCE_RECENT_LIMIT_MAX, policy.bounce_recent_window)}
                step={1}
                required
                disabled={busy}
                value={policy.bounce_recent_limit}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    bounce_recent_limit: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
            <label>
              <span>
                Out of the last emails sent <InfoTip id="mailbox.recent_window" />
              </span>
              <input
                type="number"
                min={BOUNCE_RECENT_WINDOW_MIN}
                max={BOUNCE_RECENT_WINDOW_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.bounce_recent_window}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    bounce_recent_window: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
          </div>
          <div className="form-grid sending-bounce-grid">
            <label>
              <span>Cooldown (hours) <InfoTip id="mailbox.cooldown" /></span>
              <input
                type="number"
                min={1}
                max={COOLDOWN_HOURS_MAX}
                required
                disabled={busy}
                value={policy.cooldown_hours}
                onChange={(e) => setPolicy({ ...policy, cooldown_hours: Number(e.target.value) })}
              />
            </label>
            <label>
              <span>Daily restart steps (%) <InfoTip id="mailbox.restart_steps" /></span>
              <input
                required
                disabled={busy}
                value={restartSteps}
                placeholder="25, 50, 75, 100"
                onChange={(e) => setRestartSteps(e.target.value)}
              />
            </label>
            <label>
              <span>Repeat pause window (days) <InfoTip id="mailbox.repeat_pause" /></span>
              <input
                type="number"
                min={1}
                max={REPEAT_WINDOW_DAYS_MAX}
                required
                disabled={busy}
                value={policy.repeat_pause_days}
                onChange={(e) => setPolicy({ ...policy, repeat_pause_days: Number(e.target.value) })}
              />
            </label>
          </div>
          <div className="form-grid sending-bounce-grid">
            <label>
              Daily emails per BDA
              <input
                type="number"
                min={EMAIL_TARGET_MIN}
                max={EMAIL_TARGET_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.email_target}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    email_target: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
            <label>
              Target range minimum
              <input
                type="number"
                min={EMAIL_RANGE_MIN}
                max={EMAIL_RANGE_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.email_range.min}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    email_range: { ...cur.email_range, min: Number(e.target.value) || 0 },
                  }))
                }
              />
            </label>
            <label>
              Target range maximum
              <input
                type="number"
                min={EMAIL_RANGE_MIN}
                max={EMAIL_RANGE_MAX}
                step={1}
                required
                disabled={busy}
                value={policy.email_range.max}
                onChange={(e) =>
                  setPolicy((cur) => ({
                    ...cur,
                    email_range: { ...cur.email_range, max: Number(e.target.value) || 0 },
                  }))
                }
              />
            </label>
          </div>
          <div className="form-actions">
            <ActionWithTip id="mailbox.save_rules">
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <Spinner text="Saving…" /> : 'Save sending rules'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}

/**
 * Workspace-wide Settings → Mailboxes panel (Manager only).
 * Lists every mailbox across every project with address, brand, owner, status, warm-up,
 * daily cap stepper and today's send count, plus the Manager-only Sending rules card.
 */
export function MailboxesSettings({
  projects,
  notify,
}: {
  projects: Project[];
  notify: (message: string) => void;
}) {
  const [items, setItems] = useState<MailboxPublic[]>([]);
  const [check, setCheck] = useState<SendingCheck>();
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [addingProjectId, setAddingProjectId] = useState<number | null>(null);
  const [editing, setEditing] = useState<MailboxPublic | null>(null);
  const [bounceThreshold, setBounceThreshold] = useState<number>(
    DEFAULT_SENDING_POLICY.bounce_pause_percent,
  );

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const res = await api<{ items: MailboxPublic[]; check?: SendingCheck }>('/mailboxes');
      setCheck(res.check);
      setItems(res.items);
      setLoaded(true);
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function toggleMailbox(mb: MailboxPublic) {
    setBusyId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(
        `/projects/${mb.project_id}/mailboxes/${mb.id}`,
        {
          method: 'PUT',
          body: json({ revision: mb.revision, active: !mb.active }),
        },
      );
      setItems((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...updated, project_name: item.project_name } : item,
        ),
      );
      notify(updated.active ? 'Mailbox switched on.' : 'Mailbox switched off.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function updateDailyCap(mb: MailboxPublic, nextCap: number) {
    setBusyId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(
        `/projects/${mb.project_id}/mailboxes/${mb.id}`,
        {
          method: 'PUT',
          body: json({ revision: mb.revision, daily_cap: nextCap }),
        },
      );
      setItems((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...updated, project_name: item.project_name } : item,
        ),
      );
      notify('Daily cap set to ' + updated.daily_cap + '.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function pauseMailbox(mb: MailboxPublic) {
    setBusyId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(
        `/projects/${mb.project_id}/mailboxes/${mb.id}/pause`,
        { method: 'POST', body: json({}) },
      );
      setItems((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...updated, project_name: item.project_name } : item,
        ),
      );
      notify('Mailbox paused.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function resumeMailbox(mb: MailboxPublic) {
    setBusyId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(
        `/projects/${mb.project_id}/mailboxes/${mb.id}/resume`,
        { method: 'POST', body: json({}) },
      );
      setItems((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...updated, project_name: item.project_name } : item,
        ),
      );
      notify('Mailbox resumed.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const handlePolicyLoaded = useCallback((p: SendingPolicy) => {
    setBounceThreshold(p.bounce_pause_percent);
  }, []);

  const addingProject =
    addingProjectId !== null ? projects.find((p) => p.id === addingProjectId) ?? null : null;
  const editingProject =
    editing !== null ? projects.find((p) => p.id === editing.project_id) ?? null : null;

  return (
    <div className="mailboxes-settings-stack" id="settings-mailboxes">
      <section className="panel mailboxes-panel">
        <div className="section-title">
          <h2>
            <Mail size={20} />
            Mailboxes
            {loaded && <Badge value="ready">{items.length}</Badge>}
          </h2>
          <ActionWithTip id="mailbox.add">
            <button
              type="button"
              className="button primary"
              disabled={projects.length === 0}
              onClick={() => setAddingProjectId(projects[0]?.id ?? null)}
            >
              <Plus size={15} />
              Add mailbox
            </button>
          </ActionWithTip>
        </div>
        <p className="muted">
          Each mailbox belongs to one project and one brand. Outbound sends pick the sending BDA’s
          own healthy mailbox with the most room left today, then a shared mailbox for that brand.
        </p>
        <PageHelp id="settings:mailboxes" role="admin" compact />
        {check && (
          <p className="muted">
            24 hours to {new Date(check.checked_at).toLocaleString()} · {check.placeholders} with placeholders
            {' · '}{check.failed} failed, {check.uncertain} uncertain ({check.open} open)
            {' · '}{check.unconfirmed} unconfirmed addresses · {check.below_score} qualified below {check.threshold}
            <TipButton
              type="button"
              className="text-button"
              aria-label="About the workspace email check"
              tip="Placeholders include unfinished fields and stray brackets in sent subjects or text. Failed and uncertain count delivery attempts. Open includes all unresolved attempts, however old. Unconfirmed counts emails without recorded website or personal confirmation, including replies. Companies marked Qualified with scores below the current threshold are shown for information only."
            >
              <Info size={15} />
            </TipButton>
          </p>
        )}
        {error && <Alert>{error}</Alert>}
        {loadError && items.length > 0 && (
          <ListLoadError what="mailboxes" error={loadError} onRetry={() => void load()} />
        )}
        {loading && !loaded ? (
          <Spinner text="Loading mailboxes…" />
        ) : loadError && items.length === 0 ? (
          <ListLoadError what="mailboxes" error={loadError} onRetry={() => void load()} />
        ) : items.length === 0 ? (
          <p className="muted">No mailboxes connected yet. Click Add mailbox to connect one.</p>
        ) : (
          <div className="table-scroll">
            <table className="mailboxes-table">
              <thead>
                <tr>
                  <th>Mailbox</th>
                  <th>Owner</th>
                  <th>DNS health</th>
                  <th>Status</th>
                  <th>Warm-up</th>
                  <th>Daily cap</th>
                  <th>Sent today</th>
                  <th>Bounce rate</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((mb) => {
                  const status = mailboxStatusBadge(mb);
                  const locked = Boolean(mb.project_archived_at);
                  const tip = locked ? 'Archived project' : undefined;
                  return (
                    <tr key={mb.id} title={tip}>
                      <td>
                        <div className="mailboxes-address-cell">
                          <strong>{mb.from_email || `Mailbox #${mb.id}`}</strong>
                          <div className="mailboxes-sub">
                            <span
                              className="brand-chip"
                              style={
                                { '--brand-colour': mb.brand_colour || '#2f6f4e' } as CSSProperties
                              }
                            >
                              <span className="brand-chip-dot" aria-hidden="true" />
                              {mb.brand_name}
                            </span>
                            {mb.project_name && <ProjectChip id={mb.project_id} name={mb.project_name} />}
                            {locked && <Badge value="draft">Archived project</Badge>}
                          </div>
                          <MailboxPausedNotice
                            mailbox={mb}
                            busy={locked || busyId === mb.id}
                            onKeepPaused={() => void pauseMailbox(mb)}
                            onResume={() => void resumeMailbox(mb)}
                          />
                          {mb.incoming.enabled && mb.incoming.last_error && (
                            <small className="muted">{mb.incoming.last_error}</small>
                          )}
                        </div>
                      </td>
                      <td>{mb.owner ? mb.owner.name : <span className="muted">Shared</span>}</td>
                      <td>
                        <MailboxDnsPills dns={mb.dns} />
                      </td>
                      <td>
                        <Badge value={status.value}>{status.label}</Badge>
                      </td>
                      <td className="mailboxes-nowrap">
                        <Badge value={mb.warmup.state === 'ready' ? 'ready' : 'draft'}>
                          {mb.warmup.label}
                        </Badge>
                      </td>
                      <td>
                        <MailboxCapStepper
                          mailbox={mb}
                          disabled={locked || busyId === mb.id}
                          onStep={(nextCap) => void updateDailyCap(mb, nextCap)}
                        />
                      </td>
                      <td className="mailboxes-sent-today">
                        sent today {mb.sent_today} of {mb.effective_cap}
                      </td>
                      <td className="mailboxes-nowrap">
                        <MailboxBounceCell bounce={mb.bounce} threshold={bounceThreshold} />
                      </td>
                      <td>
                        <div className="mailboxes-actions">
                          <ActionWithTip id="mailbox.edit">
                            <button
                              type="button"
                              className="text-button"
                              disabled={locked}
                              onClick={() => setEditing(mb)}
                            >
                              <Pencil size={14} />
                              Edit
                            </button>
                          </ActionWithTip>
                          {!mb.paused && (
                            <ActionWithTip id="mailbox.pause">
                              <button
                                type="button"
                                className="text-button"
                                disabled={locked || busyId === mb.id}
                                onClick={() => void pauseMailbox(mb)}
                              >
                                <Pause size={14} />
                                Pause
                              </button>
                            </ActionWithTip>
                          )}
                          <ActionWithTip id="mailbox.toggle_active">
                            <button
                              type="button"
                              className="text-button"
                              disabled={locked || busyId === mb.id}
                              onClick={() => void toggleMailbox(mb)}
                            >
                              <Power size={14} />
                              {mb.active ? 'Switch off' : 'Switch on'}
                            </button>
                          </ActionWithTip>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {addingProject && (
          <Modal title="Add mailbox" onClose={() => setAddingProjectId(null)}>
            <div className="form-stack">
              {projects.length > 1 && (
                <label>
                  Project
                  <select
                    value={String(addingProject.id)}
                    onChange={(e) => setAddingProjectId(Number(e.target.value))}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <MailboxSettings
                key={'add-' + addingProject.id}
                project={addingProject}
                mailboxId={null}
                notify={notify}
                onCancel={() => setAddingProjectId(null)}
                onSaved={() => {
                  setAddingProjectId(null);
                  void load();
                }}
              />
            </div>
          </Modal>
        )}

        {editing && editingProject && (
          <Modal
            title={'Edit mailbox · ' + (editing.from_email || '#' + editing.id)}
            onClose={() => setEditing(null)}
          >
            <MailboxSettings
              key={'edit-' + editing.id}
              project={editingProject}
              mailboxId={editing.id}
              notify={notify}
              onCancel={() => setEditing(null)}
              onSaved={() => void load()}
              onDeleted={() => {
                setEditing(null);
                void load();
              }}
            />
          </Modal>
        )}
      </section>

      <SendingRulesCard
        notify={notify}
        onSaved={() => void load()}
        onPolicyLoaded={handlePolicyLoaded}
      />
    </div>
  );
}
