import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Code2, Copy, Edit3, Globe, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { campaignStatusLabels, type Campaign, type CampaignStatus } from '../shared/campaigns';
import type { WebsiteForm, WebsiteFormSnippet } from '../shared/website-forms';
import { api, cancelRequest, date, endRequest, json, startRequest } from './api';
import { ActionWithTip, Alert, DataTable, ListLoadError, Menu, MenuItem, PageHeader, Spinner } from './ui';
import './WebsiteForms.css';
import './WorkspaceLists.css';

interface FormDraft {
  id: number | null;
  campaign_id: string;
  name: string;
  daily_cap: number;
  allowed_origins_text: string;
  active: boolean;
}

const emptyDraft: FormDraft = {
  id: null,
  campaign_id: '',
  name: '',
  daily_cap: 200,
  allowed_origins_text: '',
  active: true,
};

function parseOriginsInput(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function WebsiteForms({
  projectId,
  readOnly = false,
}: {
  projectId: number;
  readOnly?: boolean;
}) {
  const [rawForms, setForms] = useState<WebsiteForm[]>([]);
  const [rawCampaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const loaded = loadedProject === projectId;
  const forms = loaded ? rawForms : [];
  const campaigns = loaded ? rawCampaigns : [];
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');

  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const [snippet, setSnippet] = useState<WebsiteFormSnippet | null>(null);
  const [snippetLoading, setSnippetLoading] = useState(false);
  const [copied, setCopied] = useState<'url' | 'html' | null>(null);
  const activeReq = useRef<AbortController | null>(null);

  const loadAll = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const [formsRes, campRes] = await Promise.all([
        api<{ forms: WebsiteForm[] }>(`/projects/${projectId}/website-forms`, {
          signal: controller.signal,
        }),
        api<{ campaigns: Campaign[] }>(`/projects/${projectId}/campaigns`, {
          signal: controller.signal,
        }),
      ]);
      if (activeReq.current !== controller) return;
      setForms(formsRes.forms);
      setCampaigns(campRes.campaigns);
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

  async function saveForm(e: FormEvent) {
    e.preventDefault();
    if (!draft || readOnly) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const allowedOrigins = parseOriginsInput(draft.allowed_origins_text);
      if (draft.id === null) {
        await api<WebsiteForm>(`/projects/${projectId}/website-forms`, {
          method: 'POST',
          body: json({
            campaign_id: Number(draft.campaign_id),
            name: draft.name.trim(),
            daily_cap: Number(draft.daily_cap),
            allowed_origins: allowedOrigins,
          }),
        });
        setNotice('Website form endpoint created.');
      } else {
        await api<WebsiteForm>(`/projects/${projectId}/website-forms/${draft.id}`, {
          method: 'PUT',
          body: json({
            name: draft.name.trim(),
            daily_cap: Number(draft.daily_cap),
            allowed_origins: allowedOrigins,
            active: draft.active,
          }),
        });
        setNotice('Website form updated.');
      }
      setDraft(null);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function openSnippet(formId: number) {
    setSnippetLoading(true);
    setError('');
    setCopied(null);
    try {
      const res = await api<WebsiteFormSnippet>(
        `/projects/${projectId}/website-forms/${formId}/snippet`,
      );
      setSnippet(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSnippetLoading(false);
    }
  }

  async function rotateLink(form: WebsiteForm) {
    if (readOnly) return;
    setError('');
    setNotice('');
    try {
      const res = await api<{ id: number; name: string; url: string; html_snippet: string }>(
        `/projects/${projectId}/website-forms/${form.id}/rotate`,
        { method: 'POST', body: json({}) },
      );
      setSnippet({
        id: res.id,
        name: res.name,
        url: res.url,
        html_snippet: res.html_snippet,
        fields: snippet?.fields ?? [],
      });
      setNotice(`Rotated link for "${form.name}". Update the form action on your website.`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function deleteForm(form: WebsiteForm) {
    if (readOnly) return;
    setError('');
    setNotice('');
    try {
      await api(`/projects/${projectId}/website-forms/${form.id}`, { method: 'DELETE' });
      if (snippet?.id === form.id) setSnippet(null);
      setNotice(`Removed "${form.name}".`);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function copyText(kind: 'url' | 'html', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
    } catch {
      setError('Could not copy to clipboard. Select the text and copy manually.');
    }
  }

  return (
    <section className="wf-page">
      <PageHeader
        icon={<Globe size={20} />}
        object="Inbound leads"
        title="Website forms"
        helpId="website-forms"
        helpRole="admin"
        meta="Signed forms send inquiries to “They came to us” with the ad source and UTM fields."
        actions={
          !readOnly && (
            <ActionWithTip id="website_forms.new">
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                disabled={campaigns.length === 0}
                onClick={() =>
                  setDraft({
                    ...emptyDraft,
                    campaign_id: campaigns[0] ? String(campaigns[0].id) : '',
                  })
                }
              >
                <Plus size={15} />
                New website form
              </button>
            </ActionWithTip>
          )
        }
      />

      {error && <Alert>{error}</Alert>}
      {loadError && loaded && (
        <ListLoadError what="website forms" error={loadError} onRetry={() => void loadAll()} />
      )}
      {notice && (
        <div className="wf-notice" role="status">
          <Check size={16} />
          <span>{notice}</span>
        </div>
      )}

      {loading && !loaded ? (
        <Spinner text="Loading website forms…" />
      ) : loadError && !loaded ? (
        <ListLoadError what="website forms" error={loadError} onRetry={() => void loadAll()} />
      ) : (
        <>
          {campaigns.length === 0 && (
            <div className="wf-panel wf-muted">
              Create a campaign first, then add a website form endpoint for it.
            </div>
          )}

          {draft && (
            <form className="wf-panel wf-form" onSubmit={(e) => void saveForm(e)}>
              <h3>{draft.id === null ? 'New website form' : 'Edit website form'}</h3>
              <div className="wf-form-grid">
                <label className="wf-field">
                  <span>Form name</span>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="e.g. Homepage quote form"
                  />
                </label>

                {draft.id === null && (
                  <label className="wf-field">
                    <span>Campaign</span>
                    <select
                      required
                      value={draft.campaign_id}
                      onChange={(e) => setDraft({ ...draft, campaign_id: e.target.value })}
                    >
                      <option value="">Choose a campaign…</option>
                      {campaigns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({campaignStatusLabels[c.status] ?? c.status})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="wf-field">
                  <span>Daily submission limit</span>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    required
                    value={draft.daily_cap}
                    onChange={(e) => setDraft({ ...draft, daily_cap: Number(e.target.value) })}
                  />
                </label>

                <label className="wf-field wf-field-wide">
                  <span>Allowed website origins (optional, one per line)</span>
                  <textarea
                    rows={2}
                    value={draft.allowed_origins_text}
                    onChange={(e) => setDraft({ ...draft, allowed_origins_text: e.target.value })}
                    placeholder="https://www.yourcompany.com"
                  />
                </label>

                {draft.id !== null && (
                  <label className="wf-check">
                    <input
                      type="checkbox"
                      checked={draft.active}
                      onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
                    />
                    <span>Form active</span>
                  </label>
                )}
              </div>

              <div className="wf-actions">
                <ActionWithTip id="website_forms.save">
                  <button type="submit" className="wf-btn wf-btn-primary" disabled={saving}>
                    {saving ? 'Saving…' : 'Save website form'}
                  </button>
                </ActionWithTip>
                <button type="button" className="wf-btn" onClick={() => setDraft(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="wf-panel">
            {forms.length === 0 ? (
              <p className="wf-muted">No website form endpoints yet.</p>
            ) : (
              <DataTable
                label="Website forms"
                className="workspace-list wf-table"
                head={
                  <>
                    <th>Form</th>
                    <th>Campaign</th>
                    <th>Status</th>
                    <th>Daily cap</th>
                    <th>Submissions</th>
                    <th>Created</th>
                    <th>Actions</th>
                  </>
                }
              >
                {forms.map((form) => (
                  <tr key={form.id}>
                    <td data-label="Form">
                      <strong>{form.name}</strong>
                      {form.allowed_origins.length > 0 && (
                        <div className="wf-meta">{form.allowed_origins.join(', ')}</div>
                      )}
                    </td>
                    <td data-label="Campaign">
                      {form.campaign_name}
                      <span className="wf-meta">
                        {' '}
                        (
                        {campaignStatusLabels[form.campaign_status as CampaignStatus] ??
                          form.campaign_status}
                        )
                      </span>
                    </td>
                    <td data-label="Status">
                      <span className={`wf-pill ${form.active ? 'is-ok' : 'is-off'}`}>
                        {form.active ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td data-label="Daily cap">{form.daily_cap}/day</td>
                    <td data-label="Submissions">{form.submissions}</td>
                    <td data-label="Created">{date(form.created_at)}</td>
                    <td data-label="Actions">
                      <div className="wf-actions">
                        <ActionWithTip id="website_forms.snippet">
                          <button
                            type="button"
                            className="wf-btn"
                            onClick={() => void openSnippet(form.id)}
                          >
                            <Code2 size={14} />
                            HTML snippet
                          </button>
                        </ActionWithTip>
                        {!readOnly && (
                          <Menu label={'More actions for ' + form.name}>
                            <MenuItem tip="website_forms.save">
                              <button
                                type="button"

                                aria-label={`Edit ${form.name}`}
                                onClick={() =>
                                  setDraft({
                                    id: form.id,
                                    campaign_id: String(form.campaign_id),
                                    name: form.name,
                                    daily_cap: form.daily_cap,
                                    allowed_origins_text: form.allowed_origins.join('\n'),
                                    active: form.active,
                                  })
                                }
                              >
                                <Edit3 size={14} /> Edit
                              </button>
                            </MenuItem>
                            <MenuItem tip="website_forms.rotate">
                              <button
                                type="button"

                                aria-label={`Rotate link for ${form.name}`}
                                onClick={() => void rotateLink(form)}
                              >
                                <RefreshCw size={14} /> Rotate link
                              </button>
                            </MenuItem>
                            <MenuItem tip="website_forms.delete">
                              <button
                                type="button"
                                className="danger"
                                aria-label={`Delete ${form.name}`}
                                onClick={() => void deleteForm(form)}
                              >
                                <Trash2 size={14} /> Delete
                              </button>
                            </MenuItem>
                          </Menu>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </div>

          {snippetLoading && <Spinner text="Loading HTML snippet…" />}

          {snippet && (
            <div className="wf-panel wf-snippet">
              <div className="wf-snippet-head">
                <div>
                  <h3>HTML snippet: {snippet.name}</h3>
                  <p className="wf-subtitle">
                    Paste this form into your website. It includes consent, the hidden spam field,
                    and automatic UTM capture from the page link.
                  </p>
                </div>
                <button type="button" className="wf-btn" onClick={() => setSnippet(null)}>
                  Close
                </button>
              </div>

              <div className="wf-url-row">
                <input type="text" readOnly value={snippet.url} aria-label="Signed endpoint URL" />
                <ActionWithTip id="website_forms.copy">
                  <button
                    type="button"
                    className="wf-btn"
                    onClick={() => void copyText('url', snippet.url)}
                  >
                    <Copy size={14} />
                    {copied === 'url' ? 'Copied URL' : 'Copy URL'}
                  </button>
                </ActionWithTip>
              </div>

              <pre className="wf-code">{snippet.html_snippet}</pre>
              <div className="wf-actions">
                <ActionWithTip id="website_forms.copy">
                  <button
                    type="button"
                    className="wf-btn wf-btn-primary"
                    onClick={() => void copyText('html', snippet.html_snippet)}
                  >
                    <Copy size={14} />
                    {copied === 'html' ? 'Copied HTML' : 'Copy HTML snippet'}
                  </button>
                </ActionWithTip>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
