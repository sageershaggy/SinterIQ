import { TipButton } from './ui/InfoTip';
import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  ArrowLeft,
  BarChart3,
  ExternalLink,
  Megaphone,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Users,
} from 'lucide-react';
import type { Brand } from '../shared/brands';
import {
  adChannels,
  campaignMemberStatuses,
  campaignMemberStatusLabels,
  campaignStatusLabels,
  campaignTypeLabels,
  campaignTypes,
  type Campaign,
  type CampaignFormStats,
  type CampaignMember,
  type CampaignMemberStatus,
  type CampaignPayback,
  type CampaignRecentLead,
  type CampaignsResponse,
  type CampaignSubmission,
  type CampaignType,
  type ImtLists,
} from '../shared/campaigns';
import { stageLabel } from '../shared/stages';
import type { Assignee, Lead, Project, User } from '../shared/types';
import { api, cancelRequest, date, endRequest, json, startRequest } from './api';
import { leadLink } from './navigation';
import { ActionWithTip, Alert, Badge, DataTable, Empty, ListLoadError, Modal, PageHeader, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './BrandPanel.css';
import './Campaigns.css';

function formatMoneyAmount(currency: string, amount: number): string {
  return `${currency} ${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function fillConsentTemplate(template: string, brandName: string, service: string): string {
  return template
    .replaceAll('{brand}', brandName || '{brand}')
    .replaceAll('{service}', service || '{service}');
}

export default function Campaigns({
  draftId,
  focusQuery = '',
  refresh,
  project,
  user,
  notify,
}: {
  draftId?: number;
  focusQuery?: string;
  refresh: number;
  project: Project;
  user: User;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const isAdmin = user.role === 'admin';
  const canEditMembers = user.role === 'admin' && !readOnly;
  const base = '/projects/' + project.id;

  const [rawCampaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [rawRecentLeads, setRecentLeads] = useState<CampaignRecentLead[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [lists, setLists] = useState<ImtLists | null>(null);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedScope, setLoadedScope] = useState('');
  const scope = `${base}:${focusQuery}`;
  const loaded = loadedScope === scope;
  const campaigns = loaded ? rawCampaigns : [];
  const recentLeads = loaded ? rawRecentLeads : [];
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [dialogMode, setDialogMode] = useState<'new' | Campaign | null>(null);
  const [confirmStart, setConfirmStart] = useState<Campaign | null>(null);
  const [statsByCampaign, setStatsByCampaign] = useState<Record<number, CampaignFormStats>>({});
  const [submissionsCampaign, setSubmissionsCampaign] = useState<Campaign | null>(null);
  const activeReq = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const controller = startRequest(activeReq);
    const reqScope = `${base}:${focusQuery}`;
    setLoading(true);
    setLoadError('');
    try {
      const [campData, brandData, listData, memberData] = await Promise.all([
        api<CampaignsResponse>(base + '/campaigns' + (focusQuery ? '?' + focusQuery : ''), {
          signal: controller.signal,
        }),
        api<Brand[]>('/brands', { signal: controller.signal }),
        api<ImtLists>('/settings/imt-lists', { signal: controller.signal }),
        isAdmin
          ? api<Assignee[]>(base + '/assignees', { signal: controller.signal })
          : Promise.resolve<Assignee[]>([]),
      ]);
      const statEntries = await Promise.all(
        campData.campaigns.map(async (c) => {
          try {
            const stats = await api<CampaignFormStats>(`${base}/campaigns/${c.id}/form-stats`, {
              signal: controller.signal,
            });
            return [c.id, stats] as const;
          } catch {
            return null;
          }
        }),
      );
      if (activeReq.current !== controller) return;
      const nextStats: Record<number, CampaignFormStats> = {};
      for (const entry of statEntries) {
        if (entry) nextStats[entry[0]] = entry[1];
      }
      setCampaigns(campData.campaigns);
      setRecentLeads(campData.recent_leads);
      setStatsByCampaign(nextStats);
      setBrands(brandData.filter((b) => !b.archived_at));
      setLists(listData);
      setAssignees(memberData.filter((m) => m.role !== 'sales'));
      setLoadedScope(reqScope);
      setLoadError('');
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [base, isAdmin, focusQuery]);

  useEffect(() => {
    void load();
    return () => cancelRequest(activeReq);
  }, [load, refresh]);

  const [openedDraft, setOpenedDraft] = useState(false);
  useEffect(() => {
    const draft = campaigns.find((item) => item.id === draftId && item.status === 'DRAFT');
    if (!openedDraft && draft && isAdmin && !readOnly) {
      setDialogMode(draft);
      setOpenedDraft(true);
    }
  }, [campaigns, draftId, openedDraft, isAdmin, readOnly]);
  async function openForm(campaign: Campaign) {
    setBusyId(campaign.id);
    setError('');
    try {
      const { url } = await api<{ url: string }>(`${base}/campaigns/${campaign.id}/link`);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function setStatus(campaign: Campaign, status: 'LIVE' | 'PAUSED') {
    setBusyId(campaign.id);
    setError('');
    try {
      const updated = await api<Campaign>(`${base}/campaigns/${campaign.id}/status`, {
        method: 'POST',
        body: json({ status }),
      });
      setCampaigns((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      if (focusQuery) void load();
      notify(campaign.name + ': ' + (status === 'LIVE' ? 'live' : 'paused'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
      setConfirmStart(null);
    }
  }

  const selectedCampaign = campaigns.find((c) => c.id === selectedId) ?? null;

  return (
    <div className="campaigns-page">
      <PageHeader object="Campaigns" title="Campaigns"
        meta={loaded ? campaigns.length + (campaigns.length === 1 ? ' campaign' : ' campaigns') : undefined}
        helpId={selectedCampaign ? 'campaigns:detail' : 'campaigns'} helpRole={user.role}
        actions={
          <>
        {isAdmin && !selectedCampaign && (
          <ActionWithTip id="campaigns.new">
            <button
              type="button"
              className="button primary"
              disabled={loading || readOnly || brands.length === 0 || !lists}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => setDialogMode('new')}
            >
              <Plus size={16} />
              New campaign
            </button>
          </ActionWithTip>
        )}
          </>
        }
      />
      {error && <Alert>{error}</Alert>}
      {loadError && loaded && (
        <ListLoadError what="campaigns" error={loadError} onRetry={() => void load()} />
      )}

      {loading && !loaded ? (
        <Spinner text="Loading campaigns…" />
      ) : loadError && !loaded ? (
        <ListLoadError what="campaigns" error={loadError} onRetry={() => void load()} />
      ) : selectedCampaign ? (
        <CampaignDetail
          key={selectedCampaign.id}
          base={base}
          projectId={project.id}
          campaign={selectedCampaign}
          isAdmin={isAdmin}
          canEditMembers={canEditMembers}
          readOnly={readOnly}
          readOnlyTip={readOnlyTip}
          onBack={() => setSelectedId(null)}
          onEdit={() => setDialogMode(selectedCampaign)}
          onChanged={() => void load()}
          notify={notify}
        />
      ) : (
        <>
          <section className="panel">
            {campaigns.length === 0 ? (
              <Empty
                icon={<Megaphone size={24} />}
                title="No campaigns yet"
                action={
                  isAdmin ? (
                    <ActionWithTip id="campaigns.new">
                      <button
                        type="button"
                        className="button primary"
                        disabled={readOnly || brands.length === 0 || !lists}
                        title={readOnly ? readOnlyTip : undefined}
                        onClick={() => setDialogMode('new')}
                      >
                        <Plus size={16} />
                        New campaign
                      </button>
                    </ActionWithTip>
                  ) : undefined
                }
              >
                {isAdmin
                  ? 'Create an online campaign to track leads from ads by brand, service and lane.'
                  : 'Online campaigns for this project will appear here once a Manager creates one.'}
              </Empty>
            ) : (
              <div className="campaigns-table-wrap">
                <table className="campaigns-table">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Type &amp; dates</th>
                      <th>Brand and service</th>
                      <th>Cost</th>
                      <th>Companies</th>
                      <th>Qualified</th>
                      <th>Interested</th>
                      <th>Status</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {campaigns.map((campaign) => {
                      const stats = statsByCampaign[campaign.id];
                      const totals = stats?.totals;
                      const refusedTotal = (totals?.refused ?? 0) + (totals?.invalid ?? 0);
                      const dateRange =
                        campaign.start_date || campaign.end_date
                          ? `${campaign.start_date || '…'} → ${campaign.end_date || '…'}`
                          : '';
                      return (
                        <Fragment key={campaign.id}>
                          <tr>
                            <td>
                              <TipButton
                                tip="Open the campaign details."
                                type="button"
                                className="text-button campaign-name-link"
                                onClick={() => setSelectedId(campaign.id)}
                              >
                                <strong>{campaign.name}</strong>
                              </TipButton>
                              <span className="campaigns-cell-sub">
                                {campaign.channel} · {campaign.lane}
                              </span>
                            </td>
                            <td>
                              <Badge>{campaignTypeLabels[campaign.campaign_type ?? 'AD']}</Badge>
                              {dateRange && <span className="campaigns-cell-sub">{dateRange}</span>}
                            </td>
                            <td>
                              <span
                                className="brand-chip"
                                style={{ '--brand-colour': campaign.brand_colour } as CSSProperties}
                              >
                                <span className="brand-chip-dot" aria-hidden="true" />
                                {campaign.brand_name}
                              </span>
                              <span className="campaigns-cell-sub">{campaign.service}</span>
                            </td>
                            <td className="campaigns-num">
                              {campaign.actual_cost !== null && campaign.actual_cost !== undefined
                                ? formatMoneyAmount(
                                    campaign.cost_currency || 'USD',
                                    campaign.actual_cost,
                                  )
                                : '—'}
                            </td>
                            <td className="campaigns-num">{campaign.leads}</td>
                            <td className="campaigns-num">{campaign.qualified}</td>
                            <td className="campaigns-num">{campaign.interested}</td>
                            <td>
                              <span
                                className={
                                  'campaign-status-chip' +
                                  (campaign.status === 'LIVE'
                                    ? ' is-live'
                                    : campaign.status === 'PAUSED'
                                      ? ' is-paused'
                                      : '')
                                }
                              >
                                {campaignStatusLabels[campaign.status]}
                              </span>
                            </td>
                            <td className="campaigns-actions-cell">
                              <div className="campaigns-actions">
                                <ActionWithTip id="campaigns.payback">
                                  <button
                                    type="button"
                                    className="button secondary small"
                                    onClick={() => setSelectedId(campaign.id)}
                                  >
                                    <BarChart3 size={13} />
                                    Payback &amp; members
                                  </button>
                                </ActionWithTip>
                                {isAdmin && (
                                  <>
                                    <ActionWithTip id="campaigns.open_form">
                                      <button
                                        type="button"
                                        className="button secondary small"
                                        disabled={busyId === campaign.id}
                                        onClick={() => void openForm(campaign)}
                                      >
                                        <ExternalLink size={14} />
                                        Form
                                      </button>
                                    </ActionWithTip>
                                    <ActionWithTip id="campaigns.submissions">
                                      <button
                                        type="button"
                                        className="button ghost small"
                                        disabled={busyId === campaign.id}
                                        onClick={() => setSubmissionsCampaign(campaign)}
                                      >
                                        Submissions
                                      </button>
                                    </ActionWithTip>
                                    <ActionWithTip id="campaigns.toggle_status">
                                      <button
                                        type="button"
                                        className="button ghost small"
                                        title={readOnly ? readOnlyTip : undefined} disabled={busyId === campaign.id || readOnly}
                                        onClick={() =>
                                          campaign.status === 'LIVE'
                                            ? void setStatus(campaign, 'PAUSED')
                                            : setConfirmStart(campaign)
                                        }
                                      >
                                        {campaign.status === 'LIVE' ? 'Pause' : 'Start'}
                                      </button>
                                    </ActionWithTip>
                                    <ActionWithTip id="campaigns.edit">
                                      <button
                                        type="button"
                                        className="icon-button"
                                        aria-label={'Edit ' + campaign.name}
                                        title={readOnly ? readOnlyTip : undefined} disabled={busyId === campaign.id || readOnly}
                                        onClick={() => setDialogMode(campaign)}
                                      >
                                        <Pencil size={15} />
                                      </button>
                                    </ActionWithTip>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                          {totals && (
                            <tr className="campaign-activity-row">
                              <td colSpan={9}>
                                <div className="campaign-activity-strip">
                                  <span className="campaign-activity-label">
                                    Form activity (14 days)
                                  </span>
                                  <span>
                                    Companies: <strong>{totals.created}</strong>
                                  </span>
                                  <span>
                                    Repeats: <strong>{totals.duplicate}</strong>
                                  </span>
                                  <span>
                                    Blocked as spam: <strong>{totals.spam}</strong>
                                  </span>
                                  <span>
                                    Refused: <strong>{refusedTotal}</strong>
                                  </span>
                                  <span>
                                    Closed for today: <strong>{totals.capped}</strong>
                                  </span>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="campaigns-recent-header">
              <h2>New from campaigns</h2>
              <span className="campaigns-count">{recentLeads.length}</span>
            </div>
            {recentLeads.length === 0 ? (
              <p className="muted">No leads yet.</p>
            ) : (
              <div className="campaigns-recent-list">
                {recentLeads.map((lead) => (
                  <a
                    key={lead.id}
                    href={leadLink(project.id, lead.id, 'profile')}
                    className="campaigns-recent-row"
                  >
                    <div className="campaigns-recent-main">
                      <strong>{lead.name}</strong>
                      <CampaignContact email={lead.contact_email} phone={lead.contact_phone} />
                      <span className="campaigns-recent-ask">
                        {lead.campaign_name}
                        {lead.ask ? ` · “${lead.ask}”` : ''}
                      </span>
                    </div>
                    <span className="campaign-status-chip">{stageLabel(lead.stage)}</span>
                  </a>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {dialogMode && lists && (
        <CampaignDialog
          base={base}
          editing={dialogMode === 'new' ? null : dialogMode}
          brands={brands}
          lists={lists}
          assignees={assignees}
          onClose={() => setDialogMode(null)}
          onSaved={(saved, created) => {
            setCampaigns((current) =>
              created ? [saved, ...current] : current.map((c) => (c.id === saved.id ? saved : c)),
            );
            setDialogMode(null);
            notify(created ? 'Campaign saved as a draft' : 'Campaign updated');
          }}
          notify={notify}
        />
      )}

      {confirmStart && (
        <Modal title="Start campaign" onClose={() => setConfirmStart(null)}>
          <div className="form-stack">
            <p>Start this campaign? The form becomes public to anyone with the link.</p>
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={busyId === confirmStart.id}
                onClick={() => setConfirmStart(null)}
              >
                Cancel
              </button>
              <ActionWithTip id="campaigns.toggle_status">
                <button
                  type="button"
                  className="button primary"
                  disabled={busyId === confirmStart.id}
                  onClick={() => void setStatus(confirmStart, 'LIVE')}
                >
                  {busyId === confirmStart.id ? 'Starting…' : 'Start'}
                </button>
              </ActionWithTip>
            </div>
          </div>
        </Modal>
      )}

      {submissionsCampaign && isAdmin && (
        <CampaignSubmissionsModal
          base={base}
          projectId={project.id}
          campaign={submissionsCampaign}
          onClose={() => setSubmissionsCampaign(null)}
          onErased={() => void load()}
          notify={notify}
        />
      )}
    </div>
  );
}

function CampaignSubmissionsModal({
  base,
  projectId,
  campaign,
  onClose,
  onErased,
  notify,
}: {
  base: string;
  projectId: number;
  campaign: Campaign;
  onClose: () => void;
  onErased: () => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [submissions, setSubmissions] = useState<CampaignSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [erasingId, setErasingId] = useState<number | null>(null);
  const [loadError, setLoadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    api<{ submissions: CampaignSubmission[] }>(`${base}/campaigns/${campaign.id}/submissions`)
      .then((res) => {
        if (active) setSubmissions(res.submissions);
      })
      .catch((e) => {
        if (active) setLoadError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [base, campaign.id, retryKey]);

  async function erasePersonalData(submission: CampaignSubmission) {
    if (readOnly) return;
    setErasingId(submission.id);
    setError('');
    try {
      const updated = await api<{ id: number; erased_at: string }>(
        `${base}/campaigns/${campaign.id}/submissions/${submission.id}/personal-data`,
        { method: 'DELETE' },
      );
      setSubmissions((current) =>
        current.map((item) =>
          item.id === submission.id
            ? {
                ...item,
                contact_name: '',
                contact_email: '',
                contact_phone: '',
                ask: '',
                erased_at: updated.erased_at,
              }
            : item,
        ),
      );
      notify('Personal details erased');
      onErased();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setErasingId(null);
    }
  }

  return (
    <Modal title={`${campaign.name} — Submissions`} onClose={onClose} wide>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}
        {loading ? (
          <Spinner text="Loading submissions…" />
        ) : loadError ? (
          <ListLoadError
            what="submissions"
            error={loadError}
            onRetry={() => setRetryKey((n) => n + 1)}
          />
        ) : submissions.length === 0 ? (
          <p className="muted">No submissions yet.</p>
        ) : (
          <div className="campaign-submissions-list">
            {submissions.map((sub) => (
              <div key={sub.id} className="campaign-submission-item">
                <div className="campaign-submission-top">
                  <div>
                    <a href={leadLink(projectId, sub.lead_id, 'profile')}>
                      <strong>{sub.company}</strong>
                    </a>
                    <span className="campaigns-cell-sub">
                      {sub.outcome === 'CREATED' ? 'New company' : 'Repeat'} · {date(sub.created_at)}
                      {' · '}v{sub.campaign_revision}
                    </span>
                  </div>
                  {sub.erased_at ? (
                    <span className="campaign-status-chip">Personal details erased</span>
                  ) : (
                    <ActionWithTip id="campaigns.erase_submission">
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={readOnly || erasingId === sub.id}
                        title={readOnly ? readOnlyTip : undefined}
                        onClick={() => void erasePersonalData(sub)}
                      >
                        {erasingId === sub.id ? 'Erasing…' : "Erase this person's details"}
                      </button>
                    </ActionWithTip>
                  )}
                </div>
                {!sub.erased_at && <CampaignContact email={sub.contact_email} phone={sub.contact_phone} />}
                {!sub.erased_at && sub.ask && (
                  <p className="campaign-submission-ask">“{sub.ask}”</p>
                )}
                <p className="campaign-submission-consent">
                  Consent recorded {date(sub.consent_at)}: {sub.consent_text}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function CampaignContact({ email, phone }: { email: string; phone: string }) {
  if (!email && !phone) return null;
  return <span className="campaigns-cell-sub">{[email, phone].filter(Boolean).join(' · ')}</span>;
}

function CampaignDetail({
  base,
  projectId,
  campaign,
  isAdmin,
  canEditMembers,
  readOnly,
  readOnlyTip,
  onBack,
  onEdit,
  onChanged,
  notify,
}: {
  base: string;
  projectId: number;
  campaign: Campaign;
  isAdmin: boolean;
  canEditMembers: boolean;
  readOnly: boolean;
  readOnlyTip: string;
  onBack: () => void;
  onEdit: () => void;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  const [rawPayback, setPayback] = useState<CampaignPayback | null>(null);
  const [rawMembers, setMembers] = useState<CampaignMember[]>([]);
  const [loadedDetailKey, setLoadedDetailKey] = useState('');
  const detailKey = `${base}:${campaign.id}`;
  const payback = loadedDetailKey === detailKey ? rawPayback : null;
  const members = loadedDetailKey === detailKey ? rawMembers : [];
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  // Add members modal
  const [addingOpen, setAddingOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [candidates, setCandidates] = useState<Lead[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [candidatesError, setCandidatesError] = useState('');
  const [candidatesRetry, setCandidatesRetry] = useState(0);
  const activeDetailReq = useRef<AbortController | null>(null);

  const loadDetail = useCallback(async () => {
    const controller = startRequest(activeDetailReq);
    const reqKey = `${base}:${campaign.id}`;
    setLoading(true);
    setLoadError('');
    try {
      const [pb, mem] = await Promise.all([
        api<CampaignPayback>(`${base}/campaigns/${campaign.id}/payback`, {
          signal: controller.signal,
        }),
        api<{ members: CampaignMember[] }>(`${base}/campaigns/${campaign.id}/members`, {
          signal: controller.signal,
        }),
      ]);
      if (activeDetailReq.current !== controller) return;
      setPayback(pb);
      setMembers(mem.members || []);
      setLoadedDetailKey(reqKey);
      setLoadError('');
    } catch (e) {
      if (!controller.signal.aborted && activeDetailReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeDetailReq, controller)) setLoading(false);
    }
  }, [base, campaign.id]);

  useEffect(() => {
    void loadDetail();
    return () => cancelRequest(activeDetailReq);
  }, [loadDetail]);

  useEffect(() => {
    if (!addingOpen) return;
    let active = true;
    setLoadingCandidates(true);
    setCandidatesError('');
    const timer = setTimeout(() => {
      setLoadingCandidates(true);
      api<{ leads: Lead[] }>(
        `${base}/leads?page=1&page_size=50&search=${encodeURIComponent(search)}`,
      )
        .then((res) => {
          if (active) setCandidates(res.leads || []);
        })
        .catch((e) => {
          if (!active) return;
          setCandidates([]);
          setCandidatesError((e as Error).message);
        })
        .finally(() => {
          if (active) setLoadingCandidates(false);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [addingOpen, search, base, candidatesRetry]);

  async function addSelectedMembers() {
    if (!picked.length || !canEditMembers) return;
    setBusy('add');
    setError('');
    try {
      const res = await api<{ added: number; skipped: number }>(
        `${base}/campaigns/${campaign.id}/members`,
        { method: 'POST', body: json({ lead_ids: picked }) },
      );
      setAddingOpen(false);
      setPicked([]);
      notify(`Added ${res.added} ${res.added === 1 ? 'company' : 'companies'} to ${campaign.name}`);
      await loadDetail();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function updateMemberStatus(leadId: number, nextStatus: CampaignMemberStatus) {
    if (!canEditMembers) return;
    setBusy('status-' + leadId);
    setError('');
    try {
      const updated = await api<CampaignMember>(
        `${base}/campaigns/${campaign.id}/members/${leadId}`,
        { method: 'PATCH', body: json({ member_status: nextStatus }) },
      );
      setMembers((list) => list.map((m) => (m.lead_id === leadId ? updated : m)));
      notify(`Member status set to ${campaignMemberStatusLabels[nextStatus]}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeMember(member: CampaignMember) {
    if (!canEditMembers || !window.confirm(`Remove ${member.lead_name} from ${campaign.name}?`))
      return;
    setBusy('rm-' + member.lead_id);
    setError('');
    try {
      await api(`${base}/campaigns/${campaign.id}/members/${member.lead_id}`, {
        method: 'DELETE',
      });
      notify(`Removed ${member.lead_name} from ${campaign.name}`);
      await loadDetail();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const memberIds = new Set(members.map((m) => m.lead_id));

  return (
    <div className="campaign-detail">
      <div className="campaign-detail-top">
        <TipButton tip="Return to the campaign list." type="button" className="text-button" onClick={onBack}>
          <ArrowLeft size={15} /> All campaigns
        </TipButton>
        {isAdmin && (
          <ActionWithTip id="campaigns.edit">
            <button
              type="button"
              className="button secondary small"
              disabled={readOnly}
              title={readOnly ? readOnlyTip : undefined}
              onClick={onEdit}
            >
              <Pencil size={14} /> Edit campaign
            </button>
          </ActionWithTip>
        )}
      </div>

      <section className="panel">
        <div className="campaign-detail-head">
          <div>
            <h2 style={{ margin: 0 }}>{campaign.name}</h2>
            <span className="campaigns-cell-sub">
              {campaignTypeLabels[campaign.campaign_type ?? 'AD']} · {campaign.channel} ·{' '}
              {campaign.brand_name} ({campaign.service}) · {campaign.lane}
              {campaign.start_date || campaign.end_date
                ? ` · ${campaign.start_date || '…'} to ${campaign.end_date || '…'}`
                : ''}
            </span>
          </div>
          <Badge>{campaignStatusLabels[campaign.status]}</Badge>
        </div>

        {error && <Alert>{error}</Alert>}
        {loadError && (
          <ListLoadError
            what="campaign details"
            error={loadError}
            onRetry={() => void loadDetail()}
          />
        )}

        {loading && !payback ? (
          <Spinner text="Loading payback and members…" />
        ) : !payback ? null : (
          <div className="campaign-payback-card" aria-label="Campaign payback">
            <h3 style={{ marginTop: 0, marginBottom: 10 }}>Payback</h3>
            <div className="campaign-payback-grid">
              <div className="campaign-payback-stat">
                <span>Cost</span>
                <strong>
                  {payback.cost.amount !== null
                    ? formatMoneyAmount(payback.cost.currency, payback.cost.amount)
                    : 'Not set'}
                </strong>
              </div>
              <div className="campaign-payback-stat">
                <span>Companies</span>
                <strong>{payback.companies}</strong>
              </div>
              <div className="campaign-payback-stat">
                <span>Qualified</span>
                <strong>{payback.qualified}</strong>
              </div>
              <div className="campaign-payback-stat">
                <span>Replies</span>
                <strong>{payback.replies}</strong>
              </div>
              <div className="campaign-payback-stat">
                <span>Wins</span>
                <strong>
                  {payback.wins}
                  {payback.wins > 0 && (
                    <small className="muted"> ({payback.first_touch_wins} first-touch)</small>
                  )}
                </strong>
              </div>
            </div>

            <div className="campaign-attribution-row">
              <div className="campaign-attribution-box">
                <span className="campaign-attribution-title">Revenue won — First-touch</span>
                <small className="muted">
                  100% credited to each won company’s first campaign
                </small>
                <div className="campaign-attribution-vals">
                  {payback.revenue_won.first_touch.length === 0 ? (
                    <strong>—</strong>
                  ) : (
                    payback.revenue_won.first_touch.map((m) => (
                      <strong key={m.currency}>{formatMoneyAmount(m.currency, m.amount)}</strong>
                    ))
                  )}
                </div>
              </div>
              <div className="campaign-attribution-box">
                <span className="campaign-attribution-title">Revenue won — Even-split</span>
                <small className="muted">
                  Divided equally across every campaign a won company belongs to
                </small>
                <div className="campaign-attribution-vals">
                  {payback.revenue_won.even_split.length === 0 ? (
                    <strong>—</strong>
                  ) : (
                    payback.revenue_won.even_split.map((m) => (
                      <strong key={m.currency}>{formatMoneyAmount(m.currency, m.amount)}</strong>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="panel" aria-label="Campaign members">
        <div className="campaigns-recent-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0 }}>
              <Users size={16} style={{ marginRight: 6 }} />
              Members
            </h2>
            {payback && <span className="campaigns-count">{members.length}</span>}
          </div>
          {canEditMembers && (
            <ActionWithTip id="campaigns.add_member">
              <button
                type="button"
                className="button primary small"
                onClick={() => {
                  setPicked([]);
                  setSearch('');
                  setLoadingCandidates(true);
                  setAddingOpen(true);
                }}
              >
                <Plus size={14} /> Add companies
              </button>
            </ActionWithTip>
          )}
        </div>

        {loading && !payback ? (
          <Spinner text="Loading members…" />
        ) : !payback || (loadError && members.length === 0) ? null : members.length === 0 ? (
          <p className="muted">No companies in this campaign yet.</p>
        ) : (
          <DataTable
            label="Campaign members"
            head={
              <>
                <th>Company</th>
                <th>Stage</th>
                <th>Member status</th>
                <th>Added</th>
                {canEditMembers && <th aria-label="Actions" />}
              </>
            }
          >
            {members.map((m) => (
              <tr key={m.id}>
                <td data-label="Company">
                  <a href={leadLink(projectId, m.lead_id, 'profile')}>
                    <strong>{m.lead_name}</strong>
                  </a>
                  <span className="campaigns-cell-sub">
                    {m.is_first_campaign ? 'First campaign' : 'Additional campaign'}
                    {m.campaign_count > 1 ? ` · In ${m.campaign_count} campaigns` : ''}
                  </span>
                </td>
                <td data-label="Stage">
                  <Badge>{stageLabel(m.stage)}</Badge>
                </td>
                <td data-label="Member status">
                  {canEditMembers ? (
                    <select
                      aria-label={`Member status for ${m.lead_name}`}
                      value={m.member_status}
                      disabled={busy === 'status-' + m.lead_id}
                      onChange={(e) =>
                        void updateMemberStatus(m.lead_id, e.target.value as CampaignMemberStatus)
                      }
                    >
                      {campaignMemberStatuses.map((st) => (
                        <option key={st} value={st}>
                          {campaignMemberStatusLabels[st]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Badge>{campaignMemberStatusLabels[m.member_status]}</Badge>
                  )}
                </td>
                <td data-label="Added">{date(m.added_at)}</td>
                {canEditMembers && (
                  <td data-label="Actions">
                    <ActionWithTip id="campaigns.remove_member">
                      <button
                        type="button"
                        className="icon-button danger"
                        aria-label={`Remove ${m.lead_name}`}
                        disabled={Boolean(busy)}
                        onClick={() => void removeMember(m)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </ActionWithTip>
                  </td>
                )}
              </tr>
            ))}
          </DataTable>
        )}
      </section>

      {addingOpen && (
        <Modal title={`Add companies to ${campaign.name}`} onClose={() => setAddingOpen(false)} wide>
          <div className="form-stack">
            <p className="muted" style={{ margin: 0 }}>
              A company can belong to more than one campaign. Its first campaign stays recorded as
              its first-touch source.
            </p>
            <input
              type="search"
              aria-label="Search companies in this project"
              placeholder="Search companies in this project…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {loadingCandidates ? (
              <Spinner text="Loading companies…" />
            ) : candidatesError ? (
              <ListLoadError
                what="companies"
                error={candidatesError}
                onRetry={() => setCandidatesRetry((n) => n + 1)}
              />
            ) : (
              <div className="campaign-member-picker">
                {candidates.map((l) => {
                  const already = memberIds.has(l.id);
                  return (
                    <label key={l.id} className="checkbox-label">
                      <input
                        type="checkbox"
                        disabled={already}
                        checked={already || picked.includes(l.id)}
                        onChange={(e) =>
                          setPicked((cur) =>
                            e.target.checked ? [...cur, l.id] : cur.filter((id) => id !== l.id),
                          )
                        }
                      />
                      <span>
                        <strong>{l.name}</strong>
                        {already && <small className="muted"> (already a member)</small>}
                      </span>
                    </label>
                  );
                })}
                {candidates.length === 0 && <p className="muted">No matching companies found.</p>}
              </div>
            )}
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={busy === 'add'}
                onClick={() => setAddingOpen(false)}
              >
                Cancel
              </button>
              <ActionWithTip id="campaigns.add_member">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy === 'add' || picked.length === 0}
                  onClick={() => void addSelectedMembers()}
                >
                  {busy === 'add'
                    ? 'Adding…'
                    : `Add ${picked.length} ${picked.length === 1 ? 'company' : 'companies'}`}
                </button>
              </ActionWithTip>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function CampaignDialog({
  base,
  editing,
  brands,
  lists,
  assignees,
  onClose,
  onSaved,
  notify,
}: {
  base: string;
  editing: Campaign | null;
  brands: Brand[];
  lists: ImtLists;
  assignees: Assignee[];
  onClose: () => void;
  onSaved: (campaign: Campaign, created: boolean) => void;
  notify: (text: string) => void;
}) {
  const initialType: CampaignType = editing?.campaign_type ?? 'AD';
  const [campaignType, setCampaignType] = useState<CampaignType>(initialType);
  const channelOptions =
    campaignType === 'AD' ? adChannels(lists.channels) : lists.channels;
  const initialBrand =
    (editing ? brands.find((b) => b.id === editing.brand_id) : brands[0]) ?? brands[0];
  const initialService = editing?.service || initialBrand?.services[0] || '';

  const [name, setName] = useState(editing?.name ?? '');
  const [brandId, setBrandId] = useState<number>(initialBrand?.id ?? 0);
  const [service, setService] = useState(initialService);
  const [channel, setChannel] = useState(editing?.channel || channelOptions[0] || '');
  const [lane, setLane] = useState(editing?.lane || lists.lanes[0] || '');
  const [startDate, setStartDate] = useState(editing?.start_date ?? '');
  const [endDate, setEndDate] = useState(editing?.end_date ?? '');
  const [actualCost, setActualCost] = useState(
    editing?.actual_cost !== null && editing?.actual_cost !== undefined
      ? String(editing.actual_cost)
      : '',
  );
  const [costCurrency, setCostCurrency] = useState(editing?.cost_currency || 'USD');
  const [assignTo, setAssignTo] = useState<string>(
    editing?.assign_to ? String(editing.assign_to) : '',
  );
  const [headline, setHeadline] = useState(editing?.headline ?? '');
  const [intro, setIntro] = useState(editing?.intro ?? '');
  const [consentText, setConsentText] = useState(
    editing?.consent_text ??
      fillConsentTemplate(lists.consent_default, initialBrand?.name ?? '', initialService),
  );
  const [consentTouched, setConsentTouched] = useState(Boolean(editing));
  const [privacyUrl, setPrivacyUrl] = useState(editing?.privacy_url ?? '');
  const [dailyCap, setDailyCap] = useState(String(editing?.daily_cap ?? 200));
  const [busy, setBusy] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotatedUrl, setRotatedUrl] = useState('');
  const [error, setError] = useState('');

  const selectedBrand = brands.find((b) => b.id === brandId);
  const services = selectedBrand?.services ?? [];

  function handleTypeChange(nextType: CampaignType) {
    setCampaignType(nextType);
    const nextChannels = nextType === 'AD' ? adChannels(lists.channels) : lists.channels;
    if (!nextChannels.includes(channel)) {
      const preferred =
        nextType === 'EVENT'
          ? nextChannels.find((c) => /event/i.test(c))
          : nextType === 'OUTBOUND_LIST'
            ? nextChannels.find((c) => /database/i.test(c))
            : nextChannels[0];
      setChannel(preferred || nextChannels[0] || '');
    }
  }

  function handleBrandChange(nextId: number) {
    setBrandId(nextId);
    const nextBrand = brands.find((b) => b.id === nextId);
    const nextService = nextBrand?.services[0] ?? '';
    setService(nextService);
    if (!consentTouched) {
      setConsentText(
        fillConsentTemplate(lists.consent_default, nextBrand?.name ?? '', nextService),
      );
    }
  }

  function handleServiceChange(nextService: string) {
    setService(nextService);
    if (!consentTouched) {
      setConsentText(
        fillConsentTemplate(lists.consent_default, selectedBrand?.name ?? '', nextService),
      );
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const parsedCost =
        actualCost.trim() === '' ? null : Number(actualCost.trim());
      const payload = {
        name: name.trim(),
        campaign_type: campaignType,
        brand_id: brandId,
        service,
        channel,
        lane,
        start_date: startDate.trim() || null,
        end_date: endDate.trim() || null,
        actual_cost: parsedCost !== null && Number.isFinite(parsedCost) ? parsedCost : null,
        cost_currency: (costCurrency.trim().toUpperCase() || 'USD').slice(0, 3),
        assign_to: assignTo ? Number(assignTo) : null,
        headline: headline.trim(),
        intro: intro.trim(),
        consent_text: consentText.trim(),
        privacy_url: privacyUrl.trim(),
        daily_cap: Number(dailyCap) || 200,
      };
      const saved = editing
        ? await api<Campaign>(`${base}/campaigns/${editing.id}`, {
            method: 'PUT',
            body: json(payload),
          })
        : await api<Campaign>(`${base}/campaigns`, {
            method: 'POST',
            body: json(payload),
          });
      onSaved(saved, !editing);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rotateLink() {
    if (!editing) return;
    setRotating(true);
    setError('');
    try {
      const { url } = await api<{ url: string }>(`${base}/campaigns/${editing.id}/rotate-link`, {
        method: 'POST',
      });
      setRotatedUrl(url);
      notify('New form link created. The previous link stopped working.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRotating(false);
    }
  }

  return (
    <Modal title={editing ? 'Edit campaign' : 'New campaign'} onClose={onClose} wide>
      <form className="form-stack" onSubmit={(e) => void submit(e)}>
        {error && <Alert>{error}</Alert>}

        <div className="campaigns-form-grid">
          <label>
            Name
            <input
              type="text"
              value={name}
              maxLength={120}
              required
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Campaign type
            <select
              value={campaignType}
              onChange={(e) => handleTypeChange(e.target.value as CampaignType)}
            >
              {campaignTypes.map((t) => (
                <option key={t} value={t}>
                  {campaignTypeLabels[t]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="campaigns-form-grid">
          <label>
            Start date (optional)
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </label>
          <label>
            End date (optional)
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </label>
        </div>

        <div className="campaigns-form-grid">
          <label>
            Actual cost (optional)
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder="e.g. 4000"
              value={actualCost}
              onChange={(e) => setActualCost(e.target.value)}
            />
          </label>
          <label>
            Currency
            <select value={costCurrency} onChange={(e) => setCostCurrency(e.target.value)}>
              <option value="USD">USD</option>
              <option value="AED">AED</option>
              <option value="EUR">EUR</option>
              <option value="GBP">GBP</option>
            </select>
          </label>
        </div>

        <div className="campaigns-form-grid">
          <label>
            Brand
            <select
              value={brandId}
              required
              onChange={(e) => handleBrandChange(Number(e.target.value))}
            >
              {brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
          </label>

          <label>
            Service
            <select
              value={service}
              required
              onChange={(e) => handleServiceChange(e.target.value)}
            >
              {services.length === 0 ? (
                <option value="">No services on this brand</option>
              ) : (
                services.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))
              )}
            </select>
          </label>
        </div>

        <div className="campaigns-form-grid">
          <label>
            Where it runs
            <select value={channel} required onChange={(e) => setChannel(e.target.value)}>
              {channelOptions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>

          <label>
            For which companies
            <select value={lane} required onChange={(e) => setLane(e.target.value)}>
              {lists.lanes.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label>
          Who checks the leads?
          <select value={assignTo} onChange={(e) => setAssignTo(e.target.value)}>
            <option value="">Share evenly later</option>
            {assignees.map((member) => (
              <option key={member.id} value={String(member.id)}>
                {member.name}
              </option>
            ))}
          </select>
        </label>

        <label>
          Page title
          <input
            type="text"
            value={headline}
            maxLength={120}
            placeholder={name || 'Defaults to campaign name'}
            onChange={(e) => setHeadline(e.target.value)}
          />
        </label>

        <label>
          Short intro
          <textarea
            rows={2}
            value={intro}
            maxLength={300}
            placeholder="Optional one-liner shown under the title"
            onChange={(e) => setIntro(e.target.value)}
          />
        </label>

        <label>
          Consent wording {campaignType === 'AD' ? '' : '(optional for non-ad campaigns)'}
          <textarea
            rows={3}
            value={consentText}
            minLength={campaignType === 'AD' ? 20 : undefined}
            maxLength={600}
            required={campaignType === 'AD'}
            onChange={(e) => {
              setConsentTouched(true);
              setConsentText(e.target.value);
            }}
          />
          <small>
            Shown beside the consent tick box if you publish a public form (20–600 characters, plain
            text only).
          </small>
        </label>

        <div className="campaigns-form-grid">
          <label>
            Privacy link (optional)
            <input
              type="url"
              value={privacyUrl}
              placeholder="https://…"
              onChange={(e) => setPrivacyUrl(e.target.value)}
            />
          </label>

          <label>
            Daily cap
            <input
              type="number"
              min={1}
              max={2000}
              value={dailyCap}
              onChange={(e) => setDailyCap(e.target.value)}
            />
          </label>
        </div>

        {editing && (
          <div className="campaign-rotate-box">
            <div className="campaign-rotate-row">
              <div>
                <strong>Form link</strong>
                <span className="campaigns-cell-sub">
                  Rotating makes a new link and stops the old one at once.
                </span>
              </div>
              <ActionWithTip id="campaigns.rotate_link">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={rotating}
                  onClick={() => void rotateLink()}
                >
                  <RefreshCw size={14} />
                  {rotating ? 'Rotating…' : 'New link'}
                </button>
              </ActionWithTip>
            </div>
            {rotatedUrl && <code className="campaign-link-preview">{rotatedUrl}</code>}
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="campaigns.save">
            <button
              type="submit"
              className="button primary"
              disabled={busy || !name.trim() || !service || !channel || !lane}
            >
              {busy ? 'Saving…' : editing ? 'Save changes' : 'Save campaign'}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}
