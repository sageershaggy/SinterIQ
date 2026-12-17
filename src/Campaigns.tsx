import { Fragment, useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { ExternalLink, Megaphone, Pencil, Plus, RefreshCw } from 'lucide-react';
import type { Brand } from '../shared/brands';
import {
  adChannels,
  campaignStatusLabels,
  type Campaign,
  type CampaignFormStats,
  type CampaignRecentLead,
  type CampaignsResponse,
  type CampaignSubmission,
  type ImtLists,
} from '../shared/campaigns';
import { stageLabel } from '../shared/stages';
import type { Assignee, Project, User } from '../shared/types';
import { api, date, json } from './api';
import { leadLink } from './navigation';
import { Alert, Empty, Modal, Spinner } from './ui';
import './BrandPanel.css';
import './Campaigns.css';

function fillConsentTemplate(template: string, brandName: string, service: string): string {
  return template
    .replaceAll('{brand}', brandName || '{brand}')
    .replaceAll('{service}', service || '{service}');
}

export default function Campaigns({
  refresh,
  project,
  user,
  notify,
}: {
  refresh: number;
  project: Project;
  user: User;
  notify: (text: string) => void;
}) {
  const isAdmin = user.role === 'admin';
  const base = '/projects/' + project.id;

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [recentLeads, setRecentLeads] = useState<CampaignRecentLead[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [lists, setLists] = useState<ImtLists | null>(null);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [dialogMode, setDialogMode] = useState<'new' | Campaign | null>(null);
  const [confirmStart, setConfirmStart] = useState<Campaign | null>(null);
  const [statsByCampaign, setStatsByCampaign] = useState<Record<number, CampaignFormStats>>({});
  const [submissionsCampaign, setSubmissionsCampaign] = useState<Campaign | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [campData, brandData, listData, memberData] = await Promise.all([
        api<CampaignsResponse>(base + '/campaigns'),
        api<Brand[]>('/brands'),
        api<ImtLists>('/settings/imt-lists'),
        isAdmin ? api<Assignee[]>(base + '/assignees') : Promise.resolve<Assignee[]>([]),
      ]);
      const statEntries = await Promise.all(
        campData.campaigns.map(async (c) => {
          try {
            const stats = await api<CampaignFormStats>(`${base}/campaigns/${c.id}/form-stats`);
            return [c.id, stats] as const;
          } catch {
            return null;
          }
        }),
      );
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
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [base, isAdmin]);

  useEffect(() => {
    void load();
  }, [load, refresh]);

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
      notify(campaign.name + ': ' + (status === 'LIVE' ? 'live' : 'paused'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
      setConfirmStart(null);
    }
  }

  return (
    <div className="campaigns-page">
      <div className="campaigns-header">
        <div className="campaigns-header-left">
          <h1>Campaigns</h1>
          <span className="campaigns-count">{campaigns.length}</span>
        </div>
        {isAdmin && (
          <button
            type="button"
            className="button primary"
            disabled={loading || brands.length === 0 || !lists}
            onClick={() => setDialogMode('new')}
          >
            <Plus size={16} />
            New campaign
          </button>
        )}
      </div>

      {error && <Alert>{error}</Alert>}

      {loading ? (
        <Spinner text="Loading campaigns…" />
      ) : (
        <>
          <section className="panel">
            {campaigns.length === 0 ? (
              <Empty
                icon={<Megaphone size={24} />}
                title="No campaigns yet"
                action={
                  isAdmin ? (
                    <button
                      type="button"
                      className="button primary"
                      disabled={brands.length === 0 || !lists}
                      onClick={() => setDialogMode('new')}
                    >
                      <Plus size={16} />
                      New campaign
                    </button>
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
                      <th>Brand and service</th>
                      <th>Leads</th>
                      <th>Qualified</th>
                      <th>Interested</th>
                      <th>Status</th>
                      {isAdmin && <th aria-label="Actions" />}
                    </tr>
                  </thead>
                  <tbody>
                    {campaigns.map((campaign) => {
                      const stats = statsByCampaign[campaign.id];
                      const totals = stats?.totals;
                      const refusedTotal = (totals?.refused ?? 0) + (totals?.invalid ?? 0);
                      return (
                        <Fragment key={campaign.id}>
                          <tr>
                            <td>
                              <strong>{campaign.name}</strong>
                              <span className="campaigns-cell-sub">
                                {campaign.channel} · {campaign.lane}
                              </span>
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
                            {isAdmin && (
                              <td className="campaigns-actions-cell">
                                <div className="campaigns-actions">
                                  <button
                                    type="button"
                                    className="button secondary small"
                                    disabled={busyId === campaign.id}
                                    onClick={() => void openForm(campaign)}
                                  >
                                    <ExternalLink size={14} />
                                    Open the form
                                  </button>
                                  <button
                                    type="button"
                                    className="button ghost small"
                                    disabled={busyId === campaign.id}
                                    onClick={() => setSubmissionsCampaign(campaign)}
                                  >
                                    Submissions
                                  </button>
                                  <button
                                    type="button"
                                    className="button ghost small"
                                    disabled={busyId === campaign.id}
                                    onClick={() =>
                                      campaign.status === 'LIVE'
                                        ? void setStatus(campaign, 'PAUSED')
                                        : setConfirmStart(campaign)
                                    }
                                  >
                                    {campaign.status === 'LIVE' ? 'Pause' : 'Start'}
                                  </button>
                                  <button
                                    type="button"
                                    className="icon-button"
                                    aria-label={'Edit ' + campaign.name}
                                    disabled={busyId === campaign.id}
                                    onClick={() => setDialogMode(campaign)}
                                  >
                                    <Pencil size={15} />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                          {totals && (
                            <tr className="campaign-activity-row">
                              <td colSpan={isAdmin ? 7 : 6}>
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
              <button
                type="button"
                className="button primary"
                disabled={busyId === confirmStart.id}
                onClick={() => void setStatus(confirmStart, 'LIVE')}
              >
                {busyId === confirmStart.id ? 'Starting…' : 'Start'}
              </button>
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
  const [submissions, setSubmissions] = useState<CampaignSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [erasingId, setErasingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api<{ submissions: CampaignSubmission[] }>(`${base}/campaigns/${campaign.id}/submissions`)
      .then((res) => {
        if (active) setSubmissions(res.submissions);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [base, campaign.id]);

  async function erasePersonalData(submission: CampaignSubmission) {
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
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={erasingId === sub.id}
                      onClick={() => void erasePersonalData(sub)}
                    >
                      {erasingId === sub.id ? 'Erasing…' : "Erase this person's details"}
                    </button>
                  )}
                </div>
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
  const channelOptions = adChannels(lists.channels);
  const initialBrand =
    (editing ? brands.find((b) => b.id === editing.brand_id) : brands[0]) ?? brands[0];
  const initialService = editing?.service || initialBrand?.services[0] || '';

  const [name, setName] = useState(editing?.name ?? '');
  const [brandId, setBrandId] = useState<number>(initialBrand?.id ?? 0);
  const [service, setService] = useState(initialService);
  const [channel, setChannel] = useState(editing?.channel || channelOptions[0] || '');
  const [lane, setLane] = useState(editing?.lane || lists.lanes[0] || '');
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
      const payload = {
        name: name.trim(),
        brand_id: brandId,
        service,
        channel,
        lane,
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
          Consent wording
          <textarea
            rows={3}
            value={consentText}
            minLength={20}
            maxLength={600}
            required
            onChange={(e) => {
              setConsentTouched(true);
              setConsentText(e.target.value);
            }}
          />
          <small>Shown beside the consent tick box (20–600 characters, plain text only).</small>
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
              <button
                type="button"
                className="button secondary small"
                disabled={rotating}
                onClick={() => void rotateLink()}
              >
                <RefreshCw size={14} />
                {rotating ? 'Rotating…' : 'New link'}
              </button>
            </div>
            {rotatedUrl && <code className="campaign-link-preview">{rotatedUrl}</code>}
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !name.trim() || !service || !channel || !lane}
          >
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Save campaign'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
