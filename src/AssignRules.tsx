import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Check, Play, Plus, Route, Search, Trash2, Edit3 } from 'lucide-react';
import type {
  AssignRule,
  AssignRuleApplyResult,
  AssignRuleConditions,
  AssignRulePreview,
  AssignRuleTargetType,
  AssignRuleTestResult,
} from '../shared/assign-rules';
import {
  draftFromFilter,
  filterFromDraft,
  storedCompanyFilterSchema,
  type CompanyFilterDraft,
} from '../shared/company-filter';
import type { LeadFacetOptions } from '../shared/lead-filters';
import type { Brand } from '../shared/brands';
import type { Campaign, ImtLists } from '../shared/campaigns';
import type { Assignee, Lead } from '../shared/types';
import { api, cancelRequest, endRequest, json, startRequest } from './api';
import { CompanyFilterBuilder } from './CompanyFilterBuilder';
import { describeCompanyFilter, useLeadFacetOptions } from './companyFilterLabels';
import { DailyShare } from './DailyShare';
import { useViewAs } from './ViewAs';
import { ActionWithTip, Alert, DataTable, ListLoadError, PageHeader, Spinner } from './ui';
import './AssignRules.css';
import './WorkspaceLists.css';

interface RuleDraft {
  id: number | null;
  name: string;
  enabled: boolean;
  country: string;
  industry: string;
  lane: string;
  channel: string;
  campaign_id: string;
  service_fit: string;
  brand_id: string;
  came_to_us: 'any' | 'yes' | 'no';
  filter: CompanyFilterDraft;
  /** A stored filter this version cannot read. Sent back unless replaced, so the save is refused. */
  unreadable?: AssignRuleConditions['filter'];
  target_type: AssignRuleTargetType;
  target_account_id: string;
  target_account_ids: number[];
}

const emptyDraft: RuleDraft = {
  id: null,
  name: '',
  enabled: true,
  country: '',
  industry: '',
  lane: '',
  channel: '',
  campaign_id: '',
  service_fit: '',
  brand_id: '',
  came_to_us: 'any',
  filter: draftFromFilter(null),
  target_type: 'person',
  target_account_id: '',
  target_account_ids: [],
};

function draftFromRule(rule: AssignRule): RuleDraft {
  const filter = storedCompanyFilterSchema.optional().safeParse(rule.conditions.filter);
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    country: rule.conditions.country ?? '',
    industry: rule.conditions.industry ?? '',
    lane: rule.conditions.lane ?? '',
    channel: rule.conditions.channel ?? '',
    campaign_id: rule.conditions.campaign_id ? String(rule.conditions.campaign_id) : '',
    service_fit: rule.conditions.service_fit ?? '',
    brand_id: rule.conditions.brand_id ? String(rule.conditions.brand_id) : '',
    came_to_us:
      rule.conditions.came_to_us === true
        ? 'yes'
        : rule.conditions.came_to_us === false
          ? 'no'
          : 'any',
    filter: draftFromFilter(filter.data ?? null),
    unreadable: filter.success ? undefined : rule.conditions.filter,
    target_type: rule.target_type,
    target_account_id: rule.target_account_id ? String(rule.target_account_id) : '',
    target_account_ids: [...rule.target_account_ids],
  };
}

function summarizeConditions(
  cond: AssignRuleConditions,
  campaigns: Campaign[],
  brands: Brand[],
  options: LeadFacetOptions,
): string {
  const parts: string[] = [];
  if (cond.came_to_us === true) parts.push('They came to us');
  if (cond.came_to_us === false) parts.push('Found by us');
  if (cond.country) parts.push(`Country: ${cond.country}`);
  if (cond.industry) parts.push(`Industry: ${cond.industry}`);
  if (cond.lane) parts.push(`Lane: ${cond.lane}`);
  if (cond.channel) parts.push(`Channel: ${cond.channel}`);
  if (cond.campaign_id) {
    const camp = campaigns.find((c) => c.id === cond.campaign_id);
    parts.push(`Campaign: ${camp ? camp.name : `#${cond.campaign_id}`}`);
  }
  if (cond.service_fit) parts.push(`Service fit: ${cond.service_fit}`);
  if (cond.brand_id) {
    const brand = brands.find((b) => b.id === cond.brand_id);
    parts.push(`Brand: ${brand ? brand.name : `#${cond.brand_id}`}`);
  }
  if (cond.filter) {
    const filter = storedCompanyFilterSchema.safeParse(cond.filter);
    parts.push(
      filter.success
        ? describeCompanyFilter(filter.data, options)
        : 'Filter cannot be read. Edit this rule.',
    );
  }
  return parts.length ? parts.join(' · ') : 'Every company';
}

function summarizeTarget(rule: AssignRule): string {
  if (rule.target_type === 'leave_unassigned') return 'Leave unassigned';
  if (rule.target_type === 'person') {
    return (
      rule.target_account_name ||
      (rule.target_account_id ? `Account #${rule.target_account_id}` : 'No person')
    );
  }
  return rule.target_account_names.length
    ? `Fewest open among: ${rule.target_account_names.join(', ')}`
    : 'Fewest open (no people chosen)';
}

export function AssignRules({
  projectId,
  readOnly: readOnlyProp = false,
}: {
  projectId: number;
  readOnly?: boolean;
}) {
  const { readOnly: viewAsReadOnly, readOnlyTip } = useViewAs();
  const readOnly = readOnlyProp || viewAsReadOnly;
  const lockTip = viewAsReadOnly ? readOnlyTip : 'This project is archived. Restore it first.';
  const [rawRules, setRules] = useState<AssignRule[]>([]);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [lists, setLists] = useState<ImtLists>({ lanes: [], channels: [], consent_default: '' });
  const [sampleLeads, setSampleLeads] = useState<Array<{ id: number; name: string }>>([]);
  const facetOptions = useLeadFacetOptions('/projects/' + projectId, 0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [editing, setEditing] = useState<RuleDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const [testLeadId, setTestLeadId] = useState('');
  const [testResult, setTestResult] = useState<AssignRuleTestResult | null>(null);
  const [testing, setTesting] = useState(false);

  const [preview, setPreview] = useState<AssignRulePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const loaded = loadedProject === projectId;
  const rules = loaded ? rawRules : [];
  const [loadError, setLoadError] = useState('');
  const activeReq = useRef<AbortController | null>(null);

  const loadAll = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const [rulesRes, assigneesRes, campaignsRes, brandsRes, listsRes, leadsRes] =
        await Promise.all([
          api<{ rules: AssignRule[] }>(`/projects/${projectId}/assignment-rules`, {
            signal: controller.signal,
          }),
          api<Assignee[]>(`/projects/${projectId}/assignees`, { signal: controller.signal }),
          api<{ campaigns: Campaign[] }>(`/projects/${projectId}/campaigns`, {
            signal: controller.signal,
          }),
          api<Brand[]>('/brands', { signal: controller.signal }),
          api<ImtLists>('/settings/imt-lists', { signal: controller.signal }),
          api<{ leads: Lead[] }>(`/projects/${projectId}/leads?page=1&page_size=50`, {
            signal: controller.signal,
          }),
        ]);
      if (activeReq.current !== controller) return;
      setRules(rulesRes.rules);
      setAssignees(assigneesRes);
      setCampaigns(campaignsRes.campaigns);
      setBrands(brandsRes.filter((b) => !b.archived_at));
      setLists(listsRes);
      setSampleLeads(leadsRes.leads.map((l) => ({ id: l.id, name: l.name })));
      setLoadedProject(projectId);
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadAll();
    return () => cancelRequest(activeReq);
  }, [loadAll]);

  async function saveDraft(e: FormEvent) {
    e.preventDefault();
    if (!editing || readOnly) return;
    const built = filterFromDraft(editing.filter, true);
    if (built.error) return setError(built.error);
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const conditions: Omit<AssignRuleConditions, 'filter'> & {
        filter: AssignRuleConditions['filter'] | null;
      } = { filter: built.filter ?? editing.unreadable ?? null };
      if (editing.country.trim()) conditions.country = editing.country.trim();
      if (editing.industry.trim()) conditions.industry = editing.industry.trim();
      if (editing.lane.trim()) conditions.lane = editing.lane.trim();
      if (editing.channel.trim()) conditions.channel = editing.channel.trim();
      if (editing.campaign_id) conditions.campaign_id = Number(editing.campaign_id);
      if (editing.service_fit.trim()) conditions.service_fit = editing.service_fit.trim();
      if (editing.brand_id) conditions.brand_id = Number(editing.brand_id);
      if (editing.came_to_us === 'yes') conditions.came_to_us = true;
      if (editing.came_to_us === 'no') conditions.came_to_us = false;

      const payload = {
        name: editing.name.trim(),
        enabled: editing.enabled,
        conditions,
        target_type: editing.target_type,
        target_account_id:
          editing.target_type === 'person' && editing.target_account_id
            ? Number(editing.target_account_id)
            : null,
        target_account_ids: editing.target_type === 'fewest_open' ? editing.target_account_ids : [],
      };

      if (editing.id === null) {
        await api<AssignRule>(`/projects/${projectId}/assignment-rules`, {
          method: 'POST',
          body: json(payload),
        });
        setNotice('Rule added.');
      } else {
        await api<AssignRule>(`/projects/${projectId}/assignment-rules/${editing.id}`, {
          method: 'PUT',
          body: json(payload),
        });
        setNotice('Rule saved.');
      }
      setEditing(null);
      setPreview(null);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(rule: AssignRule) {
    if (readOnly) return;
    setError('');
    try {
      await api<AssignRule>(`/projects/${projectId}/assignment-rules/${rule.id}`, {
        method: 'PUT',
        body: json({
          name: rule.name,
          enabled: !rule.enabled,
          conditions: rule.conditions,
          target_type: rule.target_type,
          target_account_id: rule.target_account_id,
          target_account_ids: rule.target_account_ids,
        }),
      });
      setPreview(null);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function moveRule(index: number, delta: -1 | 1) {
    if (readOnly) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= rules.length) return;
    const nextOrder = [...rules];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(nextIdx, 0, moved);
    setError('');
    try {
      const res = await api<{ rules: AssignRule[] }>(
        `/projects/${projectId}/assignment-rules/reorder`,
        {
          method: 'POST',
          body: json({ rule_ids: nextOrder.map((r) => r.id) }),
        },
      );
      setRules(res.rules);
      setPreview(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function removeRule(rule: AssignRule) {
    if (readOnly) return;
    setError('');
    try {
      await api(`/projects/${projectId}/assignment-rules/${rule.id}`, { method: 'DELETE' });
      setNotice(`Removed "${rule.name}".`);
      setPreview(null);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function runTest() {
    if (!testLeadId) return;
    setTesting(true);
    setError('');
    try {
      const res = await api<AssignRuleTestResult>(
        `/projects/${projectId}/assignment-rules/test?lead_id=${encodeURIComponent(testLeadId)}`,
      );
      setTestResult(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setTesting(false);
    }
  }

  async function loadPreview() {
    setPreviewLoading(true);
    setError('');
    setNotice('');
    try {
      const res = await api<AssignRulePreview>(`/projects/${projectId}/assignment-rules/preview`);
      setPreview(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function confirmApply() {
    if (!preview || readOnly) return;
    setApplying(true);
    setError('');
    try {
      const res = await api<AssignRuleApplyResult>(
        `/projects/${projectId}/assignment-rules/apply`,
        {
          method: 'POST',
          body: json({ confirm: true, fingerprint: preview.fingerprint }),
        },
      );
      setPreview(null);
      setNotice(
        res.assigned > 0
          ? `Assigned ${res.assigned} ${res.assigned === 1 ? 'company' : 'companies'}.`
          : 'No unassigned companies matched an assignment rule.',
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setApplying(false);
    }
  }

  function togglePoolMember(accountId: number) {
    if (!editing) return;
    const exists = editing.target_account_ids.includes(accountId);
    setEditing({
      ...editing,
      target_account_ids: exists
        ? editing.target_account_ids.filter((id) => id !== accountId)
        : [...editing.target_account_ids, accountId],
    });
  }

  return (
    <section className="c3-page c3-assign-rules">
      <PageHeader
        icon={<Route size={20} />}
        object="Project settings"
        title="Assignment rules"
        helpId="assign-rules"
        helpRole="admin"
        meta="Rules run from top to bottom when a company is added. The first match wins."
        actions={
          <>
            <ActionWithTip id="assign_rules.apply">
              <button
                type="button"
                className="c3-btn"
                onClick={() => void loadPreview()}
                disabled={readOnly || previewLoading || loading}
                title={readOnly ? lockTip : undefined}
              >
                <Play size={15} />
                {previewLoading ? 'Checking…' : 'Apply rules to unassigned'}
              </button>
            </ActionWithTip>
            {!readOnly && (
              <ActionWithTip id="assign_rules.new">
                <button
                  type="button"
                  className="c3-btn c3-btn-primary"
                  onClick={() => setEditing({ ...emptyDraft })}
                >
                  <Plus size={15} />
                  New rule
                </button>
              </ActionWithTip>
            )}
          </>
        }
      />

      {error && <Alert>{error}</Alert>}
      {loadError && loaded && (
        <ListLoadError
          what="assignment rules"
          error={loadError}
          onRetry={() => void loadAll()}
        />
      )}
      {notice && (
        <div className="c3-notice" role="status">
          <Check size={16} />
          <span>{notice}</span>
        </div>
      )}

      <DailyShare key={projectId} projectId={projectId} readOnly={readOnly} />
      {loading && !loaded ? (
        <Spinner text="Loading assignment rules…" />
      ) : loadError && !loaded ? (
        <ListLoadError
          what="assignment rules"
          error={loadError}
          onRetry={() => void loadAll()}
        />
      ) : (
        <>
          <div className="c3-panel">
            {rules.length === 0 ? (
              loadError ? null : (
                <div className="c3-empty">
                  <p>No rules for incoming companies yet.</p>
                </div>
              )
            ) : (
              <DataTable
                label="Assignment rules"
                className="workspace-list c3-table"
                head={
                  <>
                    <th>Order</th>
                    <th>Rule</th>
                    <th>When</th>
                    <th>Assign to</th>
                    <th>On</th>
                    <th>Actions</th>
                  </>
                }
              >
                {rules.map((rule, idx) => (
                  <tr key={rule.id} className={rule.enabled ? '' : 'is-disabled'}>
                    <td data-label="Order">
                      <div className="c3-order-controls">
                        <span className="c3-order-num">{idx + 1}</span>
                        {!readOnly && (
                          <ActionWithTip id="assign_rules.move">
                            <button
                              type="button"
                              className="c3-icon-btn"
                              aria-label={`Move ${rule.name} up`}
                              disabled={idx === 0}
                              onClick={() => void moveRule(idx, -1)}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              type="button"
                              className="c3-icon-btn"
                              aria-label={`Move ${rule.name} down`}
                              disabled={idx === rules.length - 1}
                              onClick={() => void moveRule(idx, 1)}
                            >
                              <ArrowDown size={14} />
                            </button>
                          </ActionWithTip>
                        )}
                      </div>
                    </td>
                    <td data-label="Rule">
                      <strong>{rule.name}</strong>
                    </td>
                    <td data-label="When">
                      {summarizeConditions(rule.conditions, campaigns, brands, facetOptions)}
                    </td>
                    <td data-label="Assign to">{summarizeTarget(rule)}</td>
                    <td data-label="On">
                      <label className="c3-switch">
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          disabled={readOnly}
                          onChange={() => void toggleEnabled(rule)}
                        />
                        <span>{rule.enabled ? 'On' : 'Off'}</span>
                      </label>
                    </td>
                    <td data-label="Actions">
                      {!readOnly && (
                        <div className="c3-row-actions">
                          <ActionWithTip id="assign_rules.save">
                            <button
                              type="button"
                              className="c3-icon-btn"
                              aria-label={`Edit ${rule.name}`}
                              onClick={() => setEditing(draftFromRule(rule))}
                            >
                              <Edit3 size={14} />
                            </button>
                          </ActionWithTip>
                          <ActionWithTip id="assign_rules.delete">
                            <button
                              type="button"
                              className="c3-icon-btn c3-icon-danger"
                              aria-label={`Delete ${rule.name}`}
                              onClick={() => void removeRule(rule)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </ActionWithTip>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </div>

          {editing && (
            <form className="c3-panel c3-form" onSubmit={(e) => void saveDraft(e)}>
              <h3>{editing.id === null ? 'New assignment rule' : 'Edit assignment rule'}</h3>
              <div className="c3-form-grid">
                <label className="c3-field">
                  <span>Rule name</span>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    placeholder="e.g. Germany inbound to Asma"
                  />
                </label>

                <label className="c3-field">
                  <span>Source ("They came to us")</span>
                  <select
                    value={editing.came_to_us}
                    onChange={(e) =>
                      setEditing({ ...editing, came_to_us: e.target.value as 'any' | 'yes' | 'no' })
                    }
                  >
                    <option value="any">Any source</option>
                    <option value="yes">Only companies that came to us</option>
                    <option value="no">Only companies we found</option>
                  </select>
                </label>

                <label className="c3-field">
                  <span>Country</span>
                  <input
                    type="text"
                    maxLength={120}
                    value={editing.country}
                    onChange={(e) => setEditing({ ...editing, country: e.target.value })}
                    placeholder="Optional, e.g. Germany"
                  />
                </label>

                <label className="c3-field">
                  <span>Industry contains</span>
                  <input
                    type="text"
                    maxLength={200}
                    value={editing.industry}
                    onChange={(e) => setEditing({ ...editing, industry: e.target.value })}
                    placeholder="Optional, e.g. Manufacturing"
                  />
                </label>

                <label className="c3-field">
                  <span>Lane</span>
                  <select
                    value={editing.lane}
                    onChange={(e) => setEditing({ ...editing, lane: e.target.value })}
                  >
                    <option value="">Any lane</option>
                    {lists.lanes.map((lane) => (
                      <option key={lane} value={lane}>
                        {lane}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="c3-field">
                  <span>Channel</span>
                  <select
                    value={editing.channel}
                    onChange={(e) => setEditing({ ...editing, channel: e.target.value })}
                  >
                    <option value="">Any channel</option>
                    {lists.channels.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="c3-field">
                  <span>Campaign</span>
                  <select
                    value={editing.campaign_id}
                    onChange={(e) => setEditing({ ...editing, campaign_id: e.target.value })}
                  >
                    <option value="">Any campaign</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="c3-field">
                  <span>Brand</span>
                  <select
                    value={editing.brand_id}
                    onChange={(e) => setEditing({ ...editing, brand_id: e.target.value })}
                  >
                    <option value="">Any brand</option>
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="c3-field">
                  <span>Service fit</span>
                  <input
                    type="text"
                    maxLength={120}
                    value={editing.service_fit}
                    onChange={(e) => setEditing({ ...editing, service_fit: e.target.value })}
                    placeholder="Optional service name"
                  />
                </label>

                <label className="c3-field">
                  <span>Target</span>
                  <select
                    value={editing.target_type}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        target_type: e.target.value as AssignRuleTargetType,
                      })
                    }
                  >
                    <option value="person">Named person</option>
                    <option value="fewest_open">Fewest open companies among…</option>
                    <option value="leave_unassigned">Leave unassigned</option>
                  </select>
                </label>

                {editing.target_type === 'person' && (
                  <label className="c3-field">
                    <span>Person</span>
                    <select
                      required
                      value={editing.target_account_id}
                      onChange={(e) =>
                        setEditing({ ...editing, target_account_id: e.target.value })
                      }
                    >
                      <option value="">Choose a person…</option>
                      {assignees.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.open_count} open)
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {editing.target_type === 'fewest_open' && (
                  <fieldset className="c3-field c3-field-wide">
                    <legend>Choose people in this pool</legend>
                    <div className="c3-check-list">
                      {assignees.map((a) => (
                        <label key={a.id} className="c3-check-item">
                          <input
                            type="checkbox"
                            checked={editing.target_account_ids.includes(a.id)}
                            onChange={() => togglePoolMember(a.id)}
                          />
                          <span>
                            {a.name} ({a.open_count} open)
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </div>

              <CompanyFilterBuilder
                title="And the company matches (optional)"
                value={editing.filter}
                onChange={(filter) => setEditing({ ...editing, filter, unreadable: undefined })}
                options={facetOptions}
                stored
              />
              {editing.unreadable && (
                <Alert>The saved filter can no longer be read. Set it again.</Alert>
              )}
              {editing.filter.groups.length > 0 && (
                <p className="c3-muted">
                  New companies have no score or check yet. Conditions on those match when you apply
                  rules to unassigned.
                </p>
              )}

              <div className="c3-form-actions">
                <ActionWithTip id="assign_rules.save">
                  <button type="submit" className="c3-btn c3-btn-primary" disabled={saving}>
                    {saving ? 'Saving…' : 'Save rule'}
                  </button>
                </ActionWithTip>
                <button type="button" className="c3-btn" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {preview && (
            <div className="c3-panel c3-preview">
              <div className="c3-preview-head">
                <div>
                  <h3>Preview: apply rules to unassigned companies</h3>
                  <p className="c3-subtitle">
                    {preview.total_unassigned} unassigned checked · {preview.to_assign_count} will
                    be assigned · {preview.left_unassigned_count} left unassigned by rule ·{' '}
                    {preview.no_match_count} unchanged. Nothing changes until you confirm.
                  </p>
                </div>
                <div className="c3-header-actions">
                  {!readOnly && preview.to_assign_count > 0 && (
                    <ActionWithTip id="assign_rules.confirm_apply">
                      <button
                        type="button"
                        className="c3-btn c3-btn-primary"
                        disabled={applying}
                        onClick={() => void confirmApply()}
                      >
                        <Check size={15} />
                        {applying ? 'Applying…' : `Confirm (${preview.to_assign_count})`}
                      </button>
                    </ActionWithTip>
                  )}
                  <button type="button" className="c3-btn" onClick={() => setPreview(null)}>
                    Close
                  </button>
                </div>
              </div>

              {preview.matches.length === 0 ? (
                <p className="c3-muted">No unassigned companies match your active rules.</p>
              ) : (
                <DataTable
                  label="Assignment preview"
                  className="workspace-list c3-table"
                  head={
                    <>
                      <th>Company</th>
                      <th>Rule</th>
                      <th>Person</th>
                    </>
                  }
                >
                  {preview.matches.map((m) => (
                    <tr key={m.lead_id}>
                      <td data-label="Company">{m.lead_name}</td>
                      <td data-label="Rule">{m.rule_name}</td>
                      <td data-label="Person">
                        {m.action === 'leave_unassigned'
                          ? 'Leave unassigned'
                          : (m.assignee_name ?? '—')}
                      </td>
                    </tr>
                  ))}
                </DataTable>
              )}
            </div>
          )}

          <div className="c3-panel c3-test-box">
            <h3>Test with a company</h3>
            <p className="c3-subtitle">
              Check which rule would match an existing company without changing its owner.
            </p>
            <div className="c3-test-row">
              <select
                aria-label="Company to test assignment rules"
                value={testLeadId}
                onChange={(e) => setTestLeadId(e.target.value)}
              >
                <option value="">Choose a company…</option>
                {sampleLeads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} (#{l.id})
                  </option>
                ))}
              </select>
              <ActionWithTip id="assign_rules.test">
                <button
                  type="button"
                  className="c3-btn"
                  disabled={!testLeadId || testing}
                  onClick={() => void runTest()}
                >
                  <Search size={14} />
                  {testing ? 'Testing…' : 'Test rules'}
                </button>
              </ActionWithTip>
            </div>
            {testResult && (
              <div className="c3-test-result">
                <p>
                  <strong>{testResult.lead_name}:</strong>{' '}
                  {testResult.action === 'assign'
                    ? `Matches "${testResult.rule_name}" → ${testResult.assignee_name}.`
                    : testResult.action === 'leave_unassigned'
                      ? `Matches "${testResult.rule_name}" → Leave unassigned.`
                      : 'No rule matched. Usual assignment behaviour applies.'}
                </p>
                {testResult.skipped_rules.length > 0 && (
                  <ul className="c3-skipped-list">
                    {testResult.skipped_rules.map((s) => (
                      <li key={s.rule_id}>
                        Skipped "{s.rule_name}": {s.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
