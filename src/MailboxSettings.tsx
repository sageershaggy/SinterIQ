import { SignatureDesigner } from './SignatureDesigner';
import type { Signature } from '../shared/signature';
import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { Check, Mail, Power, Send, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import type { Brand } from '../shared/brands';
import type { DnsState, MailboxDnsPublic, MailboxPublic } from '../shared/mailbox';
import { sendingGaps } from '../shared/mailbox-status';
import {
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  DEFAULT_SENDING_POLICY,
  todayInWorkspaceTimeZone,
  type SendingPolicy,
} from '../shared/sending-policy';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, Spinner } from './ui';
import { IncomingSettings } from './IncomingSettings';
import './MailboxesSettings.css';

type WarmupMode = 'keep' | 'today' | 'warmed';

interface ProjectMemberOption {
  id: number;
  name: string;
  username: string;
  role: string;
}

interface MailboxFormState {
  brand_id: number;
  owner_id: number | null;
  active: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  from_name: string;
  from_email: string;
  reply_to: string;
  copy_to: string;
  signature: string;
  signature_design: Signature | null;
  daily_cap: number;
  dkim_selector: string;
  has_password: boolean;
  configured: boolean;
  revision: number;
  warning?: string;
}

function emptyForm(defaultBrandId: number, defaultDailyCap: number): MailboxFormState {
  return {
    brand_id: defaultBrandId,
    owner_id: null,
    active: true,
    host: '',
    port: 587,
    secure: false,
    username: '',
    from_name: '',
    from_email: '',
    reply_to: '',
    copy_to: '',
    signature: '',
    signature_design: null,
    daily_cap: defaultDailyCap,
    dkim_selector: '',
    has_password: false,
    configured: false,
    revision: 0,
  };
}

function fromMailbox(mb: MailboxPublic): MailboxFormState {
  return {
    brand_id: mb.brand_id,
    owner_id: mb.owner?.id ?? null,
    active: mb.active,
    host: mb.host,
    port: mb.port,
    secure: mb.secure,
    username: mb.username,
    from_name: mb.from_name,
    from_email: mb.from_email,
    reply_to: mb.reply_to,
    copy_to: mb.copy_to,
    signature: mb.signature,
    signature_design: mb.signature_design ?? null,
    daily_cap: mb.daily_cap,
    dkim_selector: mb.dns.dkim_selector,
    has_password: mb.has_password,
    configured: mb.configured,
    revision: mb.revision,
    warning: mb.warning,
  };
}

function dnsRowBadge(state: DnsState) {
  if (state === 'pass') {
    return (
      <span className="dns-pill is-ok">
        <Check size={12} />
        Passed
      </span>
    );
  }
  if (state === 'fail') {
    return (
      <span className="dns-pill is-bad">
        <X size={12} />
        Not found
      </span>
    );
  }
  return <span className="dns-pill is-unknown">Could not check</span>;
}

/**
 * Add or edit one mailbox on a project (sending + incoming IMAP).
 * Pass `mailboxId={null}` to add a new mailbox, or a numeric `mailboxId` to edit an existing one.
 */
export function MailboxSettings({
  project,
  mailboxId,
  notify,
  onSaved,
  onDeleted,
  onCancel,
}: {
  project: Project;
  mailboxId: number | null;
  notify: (message: string) => void;
  onSaved?: (mailbox?: MailboxPublic) => void;
  onDeleted?: () => void;
  onCancel?: () => void;
}) {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [members, setMembers] = useState<ProjectMemberOption[]>([]);
  const [policy, setPolicy] = useState<SendingPolicy>(DEFAULT_SENDING_POLICY);
  const [form, setForm] = useState<MailboxFormState | null>(null);
  const [stored, setStored] = useState<MailboxPublic | null>(null);
  const [warmupMode, setWarmupMode] = useState<WarmupMode>('today');
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [test, setTest] = useState('');
  const [dnsCheck, setDnsCheck] = useState<MailboxDnsPublic | null>(null);
  const [sharedWith, setSharedWith] = useState<string[]>([]);
  const [incomingRefresh, setIncomingRefresh] = useState(0);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [activeMailboxId, setActiveMailboxId] = useState<number | null>(mailboxId);

  useEffect(() => {
    setActiveMailboxId(mailboxId);
  }, [mailboxId]);

  async function reloadMailbox(targetId: number) {
    const res = await api<{ items: MailboxPublic[] }>(`/projects/${project.id}/mailboxes`);
    const found = res.items.find((m) => m.id === targetId);
    if (found) {
      setStored(found);
      setForm(fromMailbox(found));
      setDnsCheck(found.dns.checked_at ? found.dns : null);
      setSharedWith(found.incoming.shared_with);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setError('');
    setTest('');
    Promise.all([
      api<Brand[]>('/brands'),
      api<ProjectMemberOption[]>(`/projects/${project.id}/assignees`),
      api<SendingPolicy>('/settings/sending').catch(() => DEFAULT_SENDING_POLICY),
      activeMailboxId !== null
        ? api<{ items: MailboxPublic[] }>(`/projects/${project.id}/mailboxes`)
        : Promise.resolve({ items: [] as MailboxPublic[] }),
    ])
      .then(([brandList, memberList, sendingPolicy, mailboxRes]) => {
        if (cancelled) return;
        setBrands(brandList);
        setMembers(memberList);
        setPolicy(sendingPolicy);
        if (activeMailboxId !== null) {
          const found = mailboxRes.items.find((m) => m.id === activeMailboxId);
          if (found) {
            setStored(found);
            setForm(fromMailbox(found));
            setWarmupMode(found.warmup_started_on ? 'keep' : 'warmed');
            setDnsCheck(found.dns.checked_at ? found.dns : null);
            setSharedWith(found.incoming.shared_with);
          } else {
            setError('Mailbox not found.');
          }
        } else {
          setStored(null);
          setForm(emptyForm(brandList[0]?.id ?? 1, sendingPolicy.default_daily_cap));
          setWarmupMode('today');
          setDnsCheck(null);
          setSharedWith([]);
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, activeMailboxId]);

  const isEditing = activeMailboxId !== null;

  async function toggleActive() {
    if (!stored || activeMailboxId === null) return;
    setBusy('toggle');
    setError('');
    try {
      const saved = await api<MailboxPublic>(
        `/projects/${project.id}/mailboxes/${activeMailboxId}`,
        {
          method: 'PUT',
          body: json({ revision: stored.revision, active: !stored.active }),
        },
      );
      setStored(saved);
      setForm(fromMailbox(saved));
      setIncomingRefresh((n) => n + 1);
      onSaved?.(saved);
      notify(saved.active ? 'Mailbox switched on.' : 'Mailbox switched off.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function checkDns() {
    if (!form) return;
    setBusy('dns');
    setError('');
    try {
      let result: MailboxDnsPublic;
      if (isEditing && activeMailboxId !== null) {
        result = await api<MailboxDnsPublic>(
          `/projects/${project.id}/mailboxes/${activeMailboxId}/check-dns`,
          {
            method: 'POST',
            body: json({ dkim_selector: form.dkim_selector }),
          },
        );
        await reloadMailbox(activeMailboxId);
        onSaved?.();
      } else {
        result = await api<MailboxDnsPublic>(`/projects/${project.id}/mailboxes/check-dns`, {
          method: 'POST',
          body: json({
            from_email: form.from_email,
            dkim_selector: form.dkim_selector,
          }),
        });
      }
      setDnsCheck(result);
      if (result.dkim_selector && !form.dkim_selector.trim()) {
        setForm((cur) => (cur ? { ...cur, dkim_selector: result.dkim_selector } : cur));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeMailbox() {
    if (!stored || activeMailboxId === null) return;
    if (!window.confirm(`Delete ${stored.from_email || 'this mailbox'}?`)) return;
    setBusy('delete');
    setError('');
    try {
      await api(`/projects/${project.id}/mailboxes/${activeMailboxId}`, { method: 'DELETE' });
      notify('Mailbox removed.');
      onDeleted?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="mailbox-settings">
      {error && <Alert>{error}</Alert>}
      <section className="panel">
        <div className="section-title">
          <h2>
            <Mail size={20} />
            {isEditing ? 'Sending mailbox' : 'Add mailbox'}
          </h2>
          {stored && (
            <Badge value={!stored.active ? 'blocked' : stored.configured ? 'ready' : 'draft'}>
              {!stored.active
                ? 'Off'
                : stored.configured
                  ? 'Ready to send'
                  : 'Not configured · ' + sendingGaps(stored).join(' · ')}
            </Badge>
          )}
        </div>
        <p className="muted">
          Connect a mailbox for {project.name} and tag it with its brand and optional owner. Use an
          SMTP submission port — 587 with STARTTLS, or 465 with TLS.
        </p>
        {!form ? (
          !error && <Spinner text="Loading mailbox…" />
        ) : (
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy('mailbox');
              setError('');
              setTest('');
              try {
                const warmupPayload =
                  warmupMode === 'today'
                    ? { warmup_started_on: todayInWorkspaceTimeZone(Date.now(), policy.timezone) }
                    : warmupMode === 'warmed'
                      ? { warmup_started_on: null }
                      : {};
                let saved: MailboxPublic;
                if (isEditing && activeMailboxId !== null) {
                  saved = await api<MailboxPublic>(
                    `/projects/${project.id}/mailboxes/${activeMailboxId}`,
                    {
                      method: 'PUT',
                      body: json({
                        revision: form.revision,
                        brand_id: form.brand_id,
                        owner_id: form.owner_id,
                        active: form.active,
                        host: form.host,
                        port: form.port,
                        secure: form.secure,
                        username: form.username,
                        ...(password ? { password } : {}),
                        clear_password: clearPassword,
                        from_name: form.from_name,
                        from_email: form.from_email,
                        reply_to: form.reply_to,
                        copy_to: form.copy_to,
                        signature: form.signature_design ? undefined : form.signature,
                        signature_design: form.signature_design,
                        daily_cap: form.daily_cap,
                        dkim_selector: form.dkim_selector,
                        ...warmupPayload,
                      }),
                    },
                  );
                } else {
                  saved = await api<MailboxPublic>(`/projects/${project.id}/mailboxes`, {
                    method: 'POST',
                    body: json({
                      brand_id: form.brand_id,
                      owner_id: form.owner_id,
                      active: form.active,
                      host: form.host,
                      port: form.port,
                      secure: form.secure,
                      username: form.username,
                      password,
                      from_name: form.from_name,
                      from_email: form.from_email,
                      reply_to: form.reply_to,
                      copy_to: form.copy_to,
                      signature: form.signature_design ? undefined : form.signature,
                      signature_design: form.signature_design,
                      daily_cap: form.daily_cap,
                      dkim_selector: form.dkim_selector,
                      ...warmupPayload,
                    }),
                  });
                  setActiveMailboxId(saved.id);
                }
                setStored(saved);
                setForm(fromMailbox(saved));
                setDnsCheck(saved.dns.checked_at ? saved.dns : null);
                setWarmupMode(saved.warmup_started_on ? 'keep' : 'warmed');
                setPassword('');
                setClearPassword(false);
                setIncomingRefresh((n) => n + 1);
                onSaved?.(saved);
                notify(
                  isEditing
                    ? 'Mailbox saved for ' + project.name + '.'
                    : 'Mailbox added to ' + project.name + '.',
                );
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy('');
              }
            }}
          >
            <div className="form-grid">
              <label>
                Brand
                <select
                  value={String(form.brand_id)}
                  onChange={(e) => setForm({ ...form, brand_id: Number(e.target.value) })}
                  required
                >
                  {brands.map((brand) => (
                    <option key={brand.id} value={brand.id}>
                      {brand.name}
                    </option>
                  ))}
                  {stored && !brands.some((b) => b.id === stored.brand_id) && (
                    <option value={stored.brand_id}>{stored.brand_name}</option>
                  )}
                </select>
              </label>
              <label>
                Owner (leave empty for a shared mailbox)
                <select
                  value={form.owner_id === null ? '' : String(form.owner_id)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      owner_id: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                >
                  <option value="">Shared mailbox</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="form-grid">
              <label>
                SMTP host
                <input
                  value={form.host}
                  onChange={(e) => setForm({ ...form, host: e.target.value })}
                  maxLength={253}
                  placeholder="smtp.yourprovider.com"
                />
              </label>
              <label>
                Port
                <select
                  value={String(form.port)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      port: Number(e.target.value),
                      secure: e.target.value === '465',
                    })
                  }
                >
                  <option value="587">587 — STARTTLS</option>
                  <option value="465">465 — TLS</option>
                  <option value="2525">2525 — STARTTLS</option>
                </select>
              </label>
            </div>
            <div className="form-grid">
              <label>
                Username
                <input
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  maxLength={200}
                  autoComplete="off"
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  maxLength={400}
                  autoComplete="new-password"
                  placeholder={
                    form.has_password ? 'Saved · leave blank to keep' : 'Mailbox password'
                  }
                />
                <small>Encrypted at rest and never shown again.</small>
              </label>
            </div>
            <div className="form-grid">
              <label>
                From name
                <input
                  value={form.from_name}
                  onChange={(e) => setForm({ ...form, from_name: e.target.value })}
                  maxLength={120}
                  placeholder={project.name}
                />
                <small>Recipients see this name in their inbox. Leave blank to use the signature name.</small>
              </label>
              <label>
                Sender address
                <input
                  type="email"
                  value={form.from_email}
                  onChange={(e) => setForm({ ...form, from_email: e.target.value })}
                  maxLength={200}
                  placeholder="research@yourcompany.com"
                />
              </label>
            </div>
            <label>
              Reply-to (optional)
              <input
                type="email"
                value={form.reply_to}
                onChange={(e) => setForm({ ...form, reply_to: e.target.value })}
                maxLength={200}
              />
              <small>Connect this inbox below to receive its replies inside the app.</small>
            </label>
            <label>
              Copy every outreach email to
              <input
                type="email"
                value={form.copy_to}
                maxLength={200}
                onChange={(e) => setForm({ ...form, copy_to: e.target.value })}
              />
              <small>
                Receives a BCC of sent messages. Required before starting a sequence in this
                project.
              </small>
            </label>
            <label>
              Starting daily cap (10 to 50)
              <input
                type="number"
                min={DAILY_CAP_MIN}
                max={DAILY_CAP_MAX}
                step={1}
                required
                value={form.daily_cap}
                onChange={(e) => setForm({ ...form, daily_cap: Number(e.target.value) || 0 })}
              />
            </label>
            <fieldset className="mailbox-warmup-choice">
              <legend>Warm-up</legend>
              {isEditing && stored?.warmup_started_on && (
                <label className="mailbox-warmup-option">
                  <input
                    type="radio"
                    name={'warmup-mode-' + (activeMailboxId ?? 'new')}
                    checked={warmupMode === 'keep'}
                    onChange={() => setWarmupMode('keep')}
                  />
                  <span>
                    Keep current warm-up ({stored.warmup.label}, started {stored.warmup_started_on})
                  </span>
                </label>
              )}
              <label className="mailbox-warmup-option">
                <input
                  type="radio"
                  name={'warmup-mode-' + (activeMailboxId ?? 'new')}
                  checked={warmupMode === 'today'}
                  onChange={() => setWarmupMode('today')}
                />
                <span>This mailbox is new, warm-up starts today</span>
              </label>
              <label className="mailbox-warmup-option">
                <input
                  type="radio"
                  name={'warmup-mode-' + (activeMailboxId ?? 'new')}
                  checked={warmupMode === 'warmed'}
                  onChange={() => setWarmupMode('warmed')}
                />
                <span>Already warmed outside the app</span>
              </label>
            </fieldset>
            <label>
              DKIM selector
              <input
                value={form.dkim_selector}
                onChange={(e) => setForm({ ...form, dkim_selector: e.target.value })}
                maxLength={63}
                placeholder="google"
              />
              <small>
                Your email provider gives you this. Leave empty and we will try the common ones.
              </small>
            </label>
            <div className="dns-check-box">
              <div className="dns-check-head">
                <strong>Domain DNS</strong>
                <TipButton
                  tip="Check the domain’s mail records."
                  type="button"
                  className="button secondary small"
                  disabled={!!busy || !form.from_email.trim()}
                  onClick={() => void checkDns()}
                >
                  {busy === 'dns' ? (
                    <Spinner text="Checking…" />
                  ) : (
                    <>
                      <ShieldCheck size={14} />
                      Check domain DNS
                    </>
                  )}
                </TipButton>
              </div>
              {dnsCheck && (
                <div className="dns-check-rows">
                  <div className="dns-check-row">
                    <span>SPF record</span>
                    {dnsRowBadge(dnsCheck.spf)}
                  </div>
                  <div className="dns-check-row">
                    <span>DKIM signing key</span>
                    <div className="dns-check-row-meta">
                      {dnsCheck.dkim === 'unknown' && !dnsCheck.dkim_selector && (
                        <small className="muted">Enter your DKIM selector</small>
                      )}
                      {dnsRowBadge(dnsCheck.dkim)}
                    </div>
                  </div>
                  <div className="dns-check-row">
                    <span>DMARC policy</span>
                    <div className="dns-check-row-meta">
                      {dnsCheck.dmarc === 'pass' && dnsCheck.dmarc_policy === 'none' && (
                        <small className="muted">Monitoring only</small>
                      )}
                      {dnsRowBadge(dnsCheck.dmarc)}
                    </div>
                  </div>
                  {(dnsCheck.spf === 'fail' ||
                    dnsCheck.dkim === 'fail' ||
                    dnsCheck.dmarc === 'fail') && (
                    <small className="dns-pill-note is-bad">
                      Fix the record at your domain host, then check again.
                    </small>
                  )}
                </div>
              )}
            </div>
            <SignatureDesigner
              key={activeMailboxId}
              fromName={form.from_name}
              plain={form.signature}
              design={form.signature_design}
              onChange={(signature_design) => setForm({ ...form, signature_design })}
              onPlain={(signature) => setForm({ ...form, signature })}
            />
            {stored?.warning && <Alert>{stored.warning}</Alert>}
            {isEditing && form.has_password && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={clearPassword}
                  onChange={(e) => setClearPassword(e.target.checked)}
                />
                Clear the saved password on save
              </label>
            )}
            <p className="fine-print">
              Every message names the sender and carries an opt-out line. Commercial email is
              regulated — GDPR and PECR in the EU, CAN-SPAM in the US — so send only where you have
              a lawful basis, and honour replies asking to stop.
            </p>
            {test && <div className="import-result">{test}</div>}
            <div className="form-actions">
              {onCancel && (
                <button type="button" className="button secondary" onClick={onCancel}>
                  Cancel
                </button>
              )}
              {isEditing && activeMailboxId !== null && (
                <>
                  <ActionWithTip id="mailbox.toggle_active">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={!!busy}
                      onClick={() => void toggleActive()}
                    >
                      <Power size={15} />
                      {stored?.active ? 'Switch off' : 'Switch on'}
                    </button>
                  </ActionWithTip>
                  <ActionWithTip id="mailbox.delete">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={!!busy}
                      onClick={() => void removeMailbox()}
                    >
                      <Trash2 size={15} />
                      Delete
                    </button>
                  </ActionWithTip>
                  <ActionWithTip id="mailbox.test">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={!!busy || !stored?.configured}
                      onClick={async () => {
                        setBusy('mailtest');
                        setError('');
                        setTest('');
                        try {
                          const result = await api<{ sent_to: string }>(
                            `/projects/${project.id}/mailboxes/${activeMailboxId}/test`,
                            { method: 'POST', body: json({}) },
                          );
                          setTest('Test message sent to ' + result.sent_to + '.');
                        } catch (err) {
                          setError((err as Error).message);
                        } finally {
                          setBusy('');
                        }
                      }}
                    >
                      {busy === 'mailtest' ? (
                        <Spinner text="Sending…" />
                      ) : (
                        <>
                          <Send size={15} />
                          Send a test
                        </>
                      )}
                    </button>
                  </ActionWithTip>
                </>
              )}
              <ActionWithTip id="mailbox.save">
                <button className="button primary" disabled={busy === 'mailbox'}>
                  {busy === 'mailbox' ? (
                    <Spinner text="Saving…" />
                  ) : isEditing ? (
                    'Save mailbox'
                  ) : (
                    'Add mailbox'
                  )}
                </button>
              </ActionWithTip>
            </div>
          </form>
        )}
      </section>
      {sharedWith.length > 0 && (
        <div className="mailbox-shared-notice" role="note">
          <Users size={19} />
          <div>
            <strong>This inbox is also polled by {sharedWith.join(', ')}.</strong>
            <p>
              Each of those mailboxes collects its own copy of every message that arrives here. Give
              each mailbox its own inbox, or turn sync off where it is not needed.
            </p>
          </div>
        </div>
      )}
      {isEditing && activeMailboxId !== null && (
        <IncomingSettings
          project={project}
          mailboxId={activeMailboxId}
          refreshKey={incomingRefresh}
          notify={notify}
          onLoaded={(settings) => setSharedWith(settings.shared_with)}
          onSaved={() => {
            void reloadMailbox(activeMailboxId);
            onSaved?.();
          }}
        />
      )}
    </div>
  );
}
