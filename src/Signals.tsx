import type { QualificationConfirmation } from '../shared/qualification-jobs';
import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import { Copy, ExternalLink, Pencil, Radio, Sparkles } from 'lucide-react';
import { signalSources, type Signal } from '../shared/signals';
import {
  upworkWinabilityScore,
  upworkWorkflowLabels,
  upworkWorkflowStatuses,
  type UpworkJobMetadata,
  type UpworkWorkflowStatus,
} from '../shared/upwork';
import type { Project } from '../shared/types';
import { api, date, json, label, safeHref } from './api';
import { QualificationConfirm } from './QualificationConfirm';
import { analysisChanged } from './analysisActivity';
import { leadLink } from './navigation';
import {
  ActionWithTip,
  Alert,
  Badge,
  DataTable,
  EmptyState,
  FormField,
  ListLoadError,
  NewBadge,
  PageHeader,
  Spinner,
} from './ui';
import { SignalSources } from './SignalSources';
import { useViewAs } from './ViewAs';
import './Signals.css';
import './WorkspaceLists.css';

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

interface BulkActionResponse {
  action: string;
  succeeded: number;
  skipped: Array<{ id: number; reason: string }>;
  lead_ids: number[];
  job_id: number | null;
  qualify_warning: string;
}

export default function Signals({
  focusQuery = '',
  project,
  admin,
}: {
  focusQuery?: string;
  project: Project;
  admin: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const { readOnly, readOnlyTip } = useViewAs();
  const base = `/projects/${project.id}/signals`;
  const [rawSignals, setSignals] = useState<Signal[] | null>(null);
  const [loadedScope, setLoadedScope] = useState('');
  const [members, setMembers] = useState<Array<{ id: number; name: string }>>([]);
  const [upworkConnected, setUpworkConnected] = useState(false);
  const [sourcesAvailable, setSourcesAvailable] = useState(false);
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [workflowStatus, setWorkflowStatus] = useState('');
  const [sort, setSort] = useState<'newest' | 'priority'>('newest');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [editingCompanyId, setEditingCompanyId] = useState<number | null>(null);
  const [companyNameInput, setCompanyNameInput] = useState('');
  const [companyWebsiteInput, setCompanyWebsiteInput] = useState('');
  const [editingDrafts, setEditingDrafts] = useState<Record<number, string>>({});
  const [openDraftId, setOpenDraftId] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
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

  const signalScope = `${base}?${status}|${source}|${category}|${workflowStatus}|${sort}|${focusQuery}`;
  const signals = loadedScope === signalScope ? rawSignals : null;

  useEffect(() => {
    let active = true;
    setLoadError('');
    const query = new URLSearchParams({
      status,
      source,
      category,
      workflow_status: workflowStatus,
      sort,
    });
    api<{ signals: Signal[]; source_queries?: boolean }>(`${base}?${query}${focusQuery ? '&' + focusQuery : ''}`)
      .then((result) => {
        if (!active) return;
        setSignals(result.signals);
        setLoadedScope(signalScope);
        setSourcesAvailable(result.source_queries === true);
        setSelectedIds((prev) => {
          const valid = new Set(result.signals.filter((s) => s.status === 'NEW').map((s) => s.id));
          const next = new Set([...prev].filter((id) => valid.has(id)));
          return next.size === prev.size ? prev : next;
        });
      })
      .catch((e: Error) => {
        if (active) setLoadError(e.message);
      });
    return () => {
      active = false;
    };
  }, [base, status, source, category, workflowStatus, sort, refresh, focusQuery, signalScope]);

  async function act(action: () => Promise<void>, propagate = false) {
    setBusy(true);
    setError('');
    setWarning('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      if (propagate) throw e;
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

  function saveCompany(signal: Signal, event: FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    void act(async () => {
      await api(`${base}/${signal.id}/company`, {
        method: 'PATCH',
        body: json({
          company_name: companyNameInput.trim(),
          company_website: companyWebsiteInput.trim(),
        }),
      });
      setEditingCompanyId(null);
      setNotice('Company details updated.');
    });
  }

  function runBulk(action: 'accept' | 'accept_and_qualify' | 'dismiss', confirmation?: QualificationConfirmation) {
    const ids = [...selectedIds];
    if (!ids.length) return;
    return act(async () => {
      const res = await api<BulkActionResponse>(`${base}/bulk`, {
        method: 'POST',
        body: json({ ids, action, ...confirmation }),
      });
      setSelectedIds(new Set());
      const parts: string[] = [];
      if (action === 'dismiss') {
        parts.push(`Dismissed ${res.succeeded} signal${res.succeeded === 1 ? '' : 's'}.`);
      } else {
        parts.push(`Accepted ${res.succeeded} signal${res.succeeded === 1 ? '' : 's'}.`);
        if (res.job_id) {
          analysisChanged();
          parts.push(`Started qualification job #${res.job_id}.`);
        }
      }
      if (res.skipped.length) {
        parts.push(`Skipped ${res.skipped.length} (${res.skipped[0].reason})`);
      }
      setNotice(parts.join(' '));
      if (res.qualify_warning) setWarning(res.qualify_warning);
    }, !!confirmation);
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
  const selectableSignals = (signals ?? []).filter((s) => s.status === 'NEW');
  const allSelected =
    selectableSignals.length > 0 && selectableSignals.every((s) => selectedIds.has(s.id));

  function toggleSelectAll() {
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(selectableSignals.map((s) => s.id).slice(0, 50)));
  }

  function toggleSelect(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 50) next.add(id);
      return next;
    });
  }

  return (
    <div className="signals-layout">
      {confirming && (
        <QualificationConfirm
          projectId={project.id}
          title="Accept and qualify"
          count={selectedIds.size}
          label="Accept and start checks"
          onClose={() => setConfirming(false)}
          selection={{ signal_ids: [...selectedIds] }}
          onConfirm={(token) => runBulk('accept_and_qualify', token)}
        >
          <p>Accept the selected signals and check the linked companies. Multiple signals for one company count as one check.</p>
        </QualificationConfirm>
      )}
      <PageHeader
        icon={<Radio size={20} />}
        object={project.name}
        title="Signals"
        meta={signals && `${signals.length} posts shown`}
        actions={!readOnly && (
            <ActionWithTip id="signals.save_post">
              <button
                form="new-signal" type="submit" className="button primary"
                disabled={readOnly || busy}
                title={readOnly ? readOnlyTip : undefined}
              >
                Save post
              </button>
            </ActionWithTip>
        )}
        helpId="signals"
        helpRole={admin ? 'admin' : 'researcher'}
      />
      {!readOnly && <section className="panel">
        <div className="section-title">
          <h2>
            Add a post <NewBadge feature="signals" />
          </h2>
        </div>
        <form id="new-signal" className="signals-form" onSubmit={add}>
          <FormField label="Post address">
            <input name="url" type="url" required />
          </FormField>
          <FormField label="Title">
            <input name="title" required maxLength={300} />
          </FormField>
          <FormField label="Post text">
            <textarea name="text" rows={5} required maxLength={20000} />
          </FormField>
        </form>
      </section>}
      {notice && <p role="status">{notice}</p>}
      {warning && <Alert>{warning}</Alert>}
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
                  {value === 'rss' ? 'RSS / Atom' : label(value)}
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
          <label>
            Sort by
            <select value={sort} onChange={(e) => setSort(e.target.value as 'newest' | 'priority')}>
              <option value="newest">Newest</option>
              <option value="priority">Priority (Win score)</option>
            </select>
          </label>
        </div>
        {selectableSignals.length > 0 && (
          <div className="signals-bulk-bar">
            <label className="signals-select-all">
              <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
              <span>
                {selectedIds.size > 0
                  ? `${selectedIds.size} selected`
                  : `Select all new (${selectableSignals.length})`}
              </span>
            </label>
            {selectedIds.size > 0 && (
              <div className="signals-actions">
                <ActionWithTip id="signals.bulk_accept">
                  <button
                    type="button"
                    className="button"
                    disabled={readOnly || busy}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => runBulk('accept')}
                  >
                    Accept selected
                  </button>
                </ActionWithTip>
                <ActionWithTip id="signals.bulk_qualify">
                  <button
                    type="button"
                    className="button primary"
                    disabled={readOnly || busy}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => setConfirming(true)}
                  >
                    Accept &amp; qualify selected
                  </button>
                </ActionWithTip>
                <ActionWithTip id="signals.bulk_dismiss">
                  <button
                    type="button"
                    className="button"
                    disabled={readOnly || busy}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => runBulk('dismiss')}
                  >
                    Dismiss selected
                  </button>
                </ActionWithTip>
              </div>
            )}
          </div>
        )}
        {loadError && (
          <ListLoadError
            what="signals"
            error={loadError}
            onRetry={() => setRefresh((current) => current + 1)}
          />
        )}
        {!signals ? (
          !loadError && <Spinner />
        ) : loadError && signals.length === 0 ? null : signals.length === 0 ? (
          <EmptyState title="No signals match these filters." />
        ) : (
          <DataTable
            className="workspace-list signals-list"
            label="Signals"
            head={
              <>
                <th>Post</th>
                <th>Actions</th>
              </>
            }
          >
            {signals.map((signal) => {
              const isUpwork = signal.source === 'upwork';
              const winScore = isUpwork
                ? upworkWinabilityScore(signal.metadata, signal.posted_at, signal.captured_at)
                : null;
              const metaBadges = signal.metadata ? formatUpworkBadges(signal.metadata) : [];
              const draftText = editingDrafts[signal.id] ?? signal.proposal_draft ?? '';
              const showDraft = openDraftId === signal.id;
              const isEditingCompany = editingCompanyId === signal.id;
              return (
                <tr key={signal.id}>
                  <td data-label="Post">
                    <div>
                      <p className="signals-source">
                        {signal.status === 'NEW' && (
                          <input
                            type="checkbox"
                            className="signal-row-check"
                            aria-label={`Select ${signal.title}`}
                            checked={selectedIds.has(signal.id)}
                            onChange={() => toggleSelect(signal.id)}
                          />
                        )}
                        <Radio size={15} aria-hidden="true" />{' '}
                        {signal.source === 'rss' ? 'RSS / Atom' : label(signal.source)} ·{' '}
                        <Badge>
                          {isUpwork
                            ? upworkWorkflowLabels[signal.workflow_status ?? 'NEW']
                            : label(signal.status)}
                        </Badge>
                        {signal.assigned_to_name ? ` · Assigned to ${signal.assigned_to_name}` : ''}
                        {winScore !== null && (
                          <span className="signal-win-pill">Win score {winScore}</span>
                        )}
                      </p>
                      <h3>
                        <a href={safeHref(signal.url)} target="_blank" rel="noreferrer">
                          {signal.title}
                        </a>
                      </h3>
                      <p>
                        {[
                          signal.company_name ||
                            (signal.status === 'NEW' ? 'No company identified' : ''),
                          signal.company_website,
                          signal.matched_category,
                          signal.posted_at && date(signal.posted_at),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {isEditingCompany && !readOnly && (
                        <form
                          className="signal-company-edit"
                          onSubmit={(e) => saveCompany(signal, e)}
                        >
                          <label>
                            Company name
                            <input
                              value={companyNameInput}
                              onChange={(e) => setCompanyNameInput(e.target.value)}
                              required
                              maxLength={160}
                              disabled={readOnly || busy}
                              placeholder="e.g. Kestrel Robotics"
                            />
                          </label>
                          <label>
                            Company website (optional)
                            <input
                              value={companyWebsiteInput}
                              onChange={(e) => setCompanyWebsiteInput(e.target.value)}
                              maxLength={300}
                              disabled={readOnly || busy}
                              placeholder="https://example.com"
                            />
                          </label>
                          <div className="signals-actions">
                            <TipButton
                              tip="Save these company details for the signal."
                              type="submit"
                              className="button primary"
                              disabled={readOnly || busy}
                              title={readOnly ? readOnlyTip : undefined}
                            >
                              Save company
                            </TipButton>
                            <button
                              type="button"
                              className="button"
                              disabled={busy}
                              onClick={() => setEditingCompanyId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}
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
                              disabled={readOnly || busy}
                              title={readOnly ? readOnlyTip : undefined}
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
                              disabled={readOnly || busy}
                              title={readOnly ? readOnlyTip : undefined}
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
                          <TipButton
                            tip="Prepare a proposal for you to review."
                            type="button"
                            className="button"
                            disabled={readOnly || busy}
                            title={readOnly ? readOnlyTip : undefined}
                            onClick={() => draftProposal(signal)}
                          >
                            <Sparkles size={14} />
                            {signal.proposal_draft
                              ? 'Redraft proposal (AI)'
                              : 'Draft proposal (AI)'}
                          </TipButton>
                          {(signal.proposal_draft || showDraft) && (
                            <TipButton
                              tip="Show or hide the saved proposal."
                              type="button"
                              className="button"
                              onClick={() => setOpenDraftId(showDraft ? null : signal.id)}
                            >
                              {showDraft ? 'Hide draft' : 'View proposal draft'}
                            </TipButton>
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
                              readOnly={readOnly}
                              title={readOnly ? readOnlyTip : undefined}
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
                            <TipButton
                              tip="Save changes to this proposal."
                              type="button"
                              className="button primary"
                              disabled={readOnly || busy}
                              title={readOnly ? readOnlyTip : undefined}
                              onClick={() =>
                                updateWorkflow(
                                  signal,
                                  { proposal_draft: draftText },
                                  'Proposal draft saved.',
                                )
                              }
                            >
                              Save draft
                            </TipButton>
                            <TipButton
                              tip="Copy the proposal to the clipboard."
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
                            </TipButton>
                          </div>
                        </div>
                      )}
                    </div>
                  </td>
                  <td data-label="Actions">
                    <div className="signals-actions">
                      {signal.status === 'NEW' && (
                        <TipButton
                          tip="Set the company associated with this signal."
                          type="button"
                          className="button"
                          disabled={readOnly || busy}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => {
                            if (isEditingCompany) {
                              setEditingCompanyId(null);
                            } else {
                              setEditingCompanyId(signal.id);
                              setCompanyNameInput(signal.company_name || '');
                              setCompanyWebsiteInput(signal.company_website || '');
                            }
                          }}
                        >
                          <Pencil size={14} />
                          {signal.company_name ? 'Edit company' : 'Set company'}
                        </TipButton>
                      )}
                      {signal.status === 'NEW' && (!isUpwork || signal.company_name) && (
                        <>
                          <ActionWithTip id="signals.accept">
                            <button
                              className="button"
                              disabled={readOnly || busy}
                              title={readOnly ? readOnlyTip : undefined}
                              onClick={() => accept(signal, false)}
                            >
                              Accept
                            </button>
                          </ActionWithTip>
                          <ActionWithTip id="signals.accept">
                            <button
                              className="button primary"
                              disabled={readOnly || busy}
                              title={readOnly ? readOnlyTip : undefined}
                              onClick={() => accept(signal, true)}
                            >
                              Accept and qualify
                            </button>
                          </ActionWithTip>
                        </>
                      )}
                      {signal.status === 'NEW' && !isUpwork && (
                        <ActionWithTip id="signals.dismiss">
                          <button
                            className="button"
                            disabled={readOnly || busy}
                            title={readOnly ? readOnlyTip : undefined}
                            onClick={() =>
                              void act(async () => {
                                await api(`${base}/${signal.id}/dismiss`, { method: 'POST' });
                                setNotice('Signal dismissed.');
                              })
                            }
                          >
                            Dismiss
                          </button>
                        </ActionWithTip>
                      )}
                      {signal.lead_id && (
                        <a href={leadLink(project.id, signal.lead_id)}>Open lead</a>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </DataTable>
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
