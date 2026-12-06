import { useEffect, useState, type FormEvent } from 'react';
import { Copy, ExternalLink, Radio, Sparkles } from 'lucide-react';
import { signalSources, type Signal } from '../shared/signals';
import {
  upworkWorkflowLabels,
  upworkWorkflowStatuses,
  type UpworkJobMetadata,
  type UpworkWorkflowStatus,
} from '../shared/upwork';
import type { Project } from '../shared/types';
import { api, date, json, label, safeHref } from './api';
import { leadLink } from './navigation';
import { Alert, NewBadge, Spinner } from './ui';
import { SignalSources } from './SignalSources';
import './Signals.css';

function formatUpworkBadges(meta: UpworkJobMetadata): string[] {
  const badges: string[] = [];
  if (meta.job_type === 'FIXED' && meta.budget !== null)
    badges.push(`Fixed ${meta.currency} ${meta.budget.toLocaleString()}`);
  else if (meta.job_type === 'HOURLY' && (meta.hourly_min !== null || meta.hourly_max !== null))
    badges.push(`Hourly ${meta.currency} ${meta.hourly_min ?? '?'}–${meta.hourly_max ?? '?'}/hr`);
  if (meta.experience_level) badges.push(label(meta.experience_level));
  if (meta.proposals_count !== null) badges.push(`${meta.proposals_count} proposals`);
  if (meta.client_payment_verified === true) badges.push('Payment verified');
  else if (meta.client_payment_verified === false) badges.push('Payment unverified');
  if (meta.client_total_spent !== null)
    badges.push(`Spent $${Math.round(meta.client_total_spent).toLocaleString()}`);
  if (meta.client_total_hires !== null) badges.push(`${meta.client_total_hires} hires`);
  if (meta.client_rating !== null && meta.client_rating > 0)
    badges.push(`${meta.client_rating.toFixed(1)}★`);
  if (meta.client_country) badges.push(meta.client_country);
  return badges;
}

export default function Signals({ project, admin }: { project: Project; admin: boolean }) {
  const base = `/projects/${project.id}/signals`;
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [members, setMembers] = useState<Array<{ id: number; name: string }>>([]);
  const [upworkConnected, setUpworkConnected] = useState(false);
  const [sourcesAvailable, setSourcesAvailable] = useState(false);
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [workflowStatus, setWorkflowStatus] = useState('');
  const [editingDrafts, setEditingDrafts] = useState<Record<number, string>>({});
  const [openDraftId, setOpenDraftId] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    api<{ members?: Array<{ id: number; name: string }>; upwork_connected?: boolean }>(
      `${base}/context`,
    )
      .then((ctx) => {
        if (!active) return;
        setMembers(ctx.members ?? []);
        setUpworkConnected(ctx.upwork_connected === true);
      })
      .catch(() => {
        // Optional context; the signals list handles its own errors.
      });
    return () => {
      active = false;
    };
  }, [base]);

  useEffect(() => {
    let active = true;
    setSignals(null);
    setLoadError('');
    const query = new URLSearchParams({
      status,
      source,
      category,
      workflow_status: workflowStatus,
    });
    api<{ signals: Signal[]; source_queries?: boolean }>(`${base}?${query}`)
      .then((result) => {
        if (!active) return;
        setSignals(result.signals);
        setSourcesAvailable(result.source_queries === true);
      })
      .catch((e: Error) => {
        if (active) setLoadError(e.message);
      });
    return () => {
      active = false;
    };
  }, [base, status, source, category, workflowStatus, refresh]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setRefresh((current) => current + 1);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void act(async () => {
      const result = await api<{ duplicate?: boolean }>(base, { method: 'POST', body: json(body) });
      form.reset();
      setNotice(result.duplicate ? 'This post is already in Signals.' : 'Post saved.');
    });
  }

  function accept(signal: Signal, qualify: boolean) {
    void act(async () => {
      const { lead_id } = await api<{ lead_id: number }>(`${base}/${signal.id}/accept`, {
        method: 'POST',
      });
      setNotice('Signal accepted.');
      if (qualify) {
        await api(`/projects/${project.id}/leads/${lead_id}/qualify`, {
          method: 'POST',
          body: json({}),
        });
        window.location.hash = leadLink(project.id, lead_id);
      }
    });
  }

  function updateWorkflow(
    signal: Signal,
    patch: {
      workflow_status?: UpworkWorkflowStatus;
      assigned_to?: number | null;
      proposal_draft?: string;
    },
    message: string,
  ) {
    void act(async () => {
      await api(`${base}/${signal.id}/workflow`, { method: 'PATCH', body: json(patch) });
      setNotice(message);
    });
  }

  function draftProposal(signal: Signal) {
    void act(async () => {
      const { signal: updated } = await api<{ signal: Signal }>(`${base}/${signal.id}/proposal`, {
        method: 'POST',
        body: json({}),
      });
      setEditingDrafts((prev) => ({ ...prev, [signal.id]: updated.proposal_draft || '' }));
      setOpenDraftId(signal.id);
      setNotice('Upwork proposal draft ready for review.');
    });
  }

  const serviceCategories = project.rubric.categories?.map(({ name }) => name) ?? [];

  return (
    <div className="signals-layout">
      <section className="panel">
        <div className="section-title">
          <h2>
            Add a post <NewBadge feature="signals" />
          </h2>
        </div>
        <form className="signals-form" onSubmit={add}>
          <label>
            Post address
            <input name="url" type="url" required />
          </label>
          <label>
            Title
            <input name="title" required maxLength={300} />
          </label>
          <label>
            Post text
            <textarea name="text" rows={5} required maxLength={20000} />
          </label>
          <div>
            <button className="button primary" disabled={busy}>
              Save post
            </button>
          </div>
        </form>
      </section>
      {notice && <p role="status">{notice}</p>}
      {error && <Alert>{error}</Alert>}
      <section className="panel">
        <div className="signals-filters">
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {['NEW', 'ACCEPTED', 'DISMISSED'].map((value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Source
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">All sources</option>
              {signalSources.map((value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Service category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {serviceCategories.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Proposal stage
            <select value={workflowStatus} onChange={(e) => setWorkflowStatus(e.target.value)}>
              <option value="">All stages</option>
              {upworkWorkflowStatuses.map((value) => (
                <option key={value} value={value}>
                  {upworkWorkflowLabels[value]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {loadError ? (
          <Alert>{loadError}</Alert>
        ) : !signals ? (
          <Spinner />
        ) : signals.length === 0 ? (
          <p className="muted">No signals match these filters.</p>
        ) : (
          <ul className="signals-list">
            {signals.map((signal) => {
              const isUpwork = signal.source === 'upwork';
              const metaBadges = signal.metadata ? formatUpworkBadges(signal.metadata) : [];
              const draftText = editingDrafts[signal.id] ?? signal.proposal_draft ?? '';
              const showDraft = openDraftId === signal.id;
              return (
                <li key={signal.id}>
                  <div>
                    <p className="signals-source">
                      <Radio size={15} aria-hidden="true" /> {label(signal.source)} ·{' '}
                      {isUpwork
                        ? upworkWorkflowLabels[signal.workflow_status ?? 'NEW']
                        : label(signal.status)}
                      {signal.assigned_to_name ? ` · Assigned to ${signal.assigned_to_name}` : ''}
                    </p>
                    <h3>
                      <a href={safeHref(signal.url)} target="_blank" rel="noreferrer">
                        {signal.title}
                      </a>
                    </h3>
                    <p>
                      {[
                        signal.company_name,
                        signal.matched_category,
                        signal.posted_at && date(signal.posted_at),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {metaBadges.length > 0 && (
                      <div className="signal-meta-row">
                        {metaBadges.map((item) => (
                          <span key={item} className="signal-meta-pill">
                            {item}
                          </span>
                        ))}
                      </div>
                    )}
                    {signal.metadata?.skills?.length ? (
                      <div className="signal-meta-row">
                        {signal.metadata.skills.map((skill) => (
                          <span key={skill} className="signal-skill-pill">
                            {skill}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {signal.quote && <blockquote>{signal.quote}</blockquote>}

                    {isUpwork && (
                      <div className="upwork-workflow-bar">
                        <label>
                          Stage
                          <select
                            disabled={busy}
                            value={signal.workflow_status ?? 'NEW'}
                            onChange={(e) =>
                              updateWorkflow(
                                signal,
                                { workflow_status: e.target.value as UpworkWorkflowStatus },
                                'Proposal stage updated.',
                              )
                            }
                          >
                            {upworkWorkflowStatuses.map((stage) => (
                              <option key={stage} value={stage}>
                                {upworkWorkflowLabels[stage]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Owner
                          <select
                            disabled={busy}
                            value={signal.assigned_to ?? ''}
                            onChange={(e) =>
                              updateWorkflow(
                                signal,
                                { assigned_to: e.target.value ? Number(e.target.value) : null },
                                'Proposal owner updated.',
                              )
                            }
                          >
                            <option value="">Unassigned</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={() => draftProposal(signal)}
                        >
                          <Sparkles size={14} />
                          {signal.proposal_draft ? 'Redraft proposal (AI)' : 'Draft proposal (AI)'}
                        </button>
                        {(signal.proposal_draft || showDraft) && (
                          <button
                            type="button"
                            className="button"
                            onClick={() => setOpenDraftId(showDraft ? null : signal.id)}
                          >
                            {showDraft ? 'Hide draft' : 'View proposal draft'}
                          </button>
                        )}
                        <a
                          className="button primary"
                          href={safeHref(signal.url)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLink size={14} />
                          Open on Upwork
                        </a>
                      </div>
                    )}

                    {isUpwork && showDraft && (
                      <div className="upwork-proposal-box">
                        <label>
                          Upwork proposal draft (review and submit directly on Upwork)
                          <textarea
                            rows={7}
                            value={draftText}
                            onChange={(e) =>
                              setEditingDrafts((prev) => ({
                                ...prev,
                                [signal.id]: e.target.value,
                              }))
                            }
                          />
                        </label>
                        <div className="signals-actions">
                          <button
                            type="button"
                            className="button primary"
                            disabled={busy}
                            onClick={() =>
                              updateWorkflow(
                                signal,
                                { proposal_draft: draftText },
                                'Proposal draft saved.',
                              )
                            }
                          >
                            Save draft
                          </button>
                          <button
                            type="button"
                            className="button"
                            disabled={!draftText.trim()}
                            onClick={() =>
                              void navigator.clipboard
                                ?.writeText(draftText)
                                .then(() => setNotice('Proposal copied to clipboard.'))
                            }
                          >
                            <Copy size={14} />
                            Copy proposal
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="signals-actions">
                    {signal.status === 'NEW' && (!isUpwork || signal.company_name) && (
                      <>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => accept(signal, false)}
                        >
                          Accept
                        </button>
                        <button
                          className="button primary"
                          disabled={busy}
                          onClick={() => accept(signal, true)}
                        >
                          Accept and qualify
                        </button>
                      </>
                    )}
                    {signal.status === 'NEW' && !isUpwork && (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await api(`${base}/${signal.id}/dismiss`, { method: 'POST' });
                            setNotice('Signal dismissed.');
                          })
                        }
                      >
                        Dismiss
                      </button>
                    )}
                    {signal.lead_id && <a href={leadLink(project.id, signal.lead_id)}>Open lead</a>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {admin && sourcesAvailable && (
        <SignalSources
          base={`${base}/queries`}
          categories={serviceCategories}
          upworkConnected={upworkConnected}
          onSignalsChanged={() => setRefresh((current) => current + 1)}
        />
      )}
    </div>
  );
}
