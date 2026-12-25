import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Eye,
  History,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Brand } from '../shared/brands';
import {
  templateAvailabilityLabels,
  templatePurposeLabels,
  templatePurposes,
  templateStatusLabels,
  type EmailSnippet,
  type LibraryTemplate,
  type TemplateAvailability,
  type TemplatePreviewResult,
  type TemplatePurpose,
  type TemplateRevision,
} from '../shared/template-library';
import type { Lead } from '../shared/types';
import { pageHelp } from '../shared/page-help';
import { api, cancelRequest, date, endRequest, json, startRequest } from './api';
import {
  ActionWithTip,
  Alert,
  Badge,
  DataTable,
  EmptyState,
  ListLoadError,
  Modal,
  PageHelp,
  Spinner,
  TipButton,
} from './ui';
import { RichEmailEditor } from './RichEmailEditor';
import { useViewAs } from './ViewAs';
import './C4EmailTools.css';

const framed = (html: string) =>
  '<!doctype html><html><body style="margin:0;padding:12px 16px;font:14px/1.6 -apple-system,Segoe UI,Arial,sans-serif;color:#25352e">' +
  html +
  '</body></html>';

export function canEditTemplate(
  t: Pick<LibraryTemplate, 'status' | 'owner_id'>,
  isAdmin: boolean,
  currentUserId?: number,
): boolean {
  if (t.status === 'RETIRED') return false;
  if (isAdmin) return true;
  return currentUserId !== undefined && t.owner_id === currentUserId && t.status === 'DRAFT';
}

export function canManageSnippet(
  s: Pick<EmailSnippet, 'owner_id'>,
  isAdmin: boolean,
  currentUserId?: number,
): boolean {
  if (isAdmin) return true;
  return currentUserId !== undefined && s.owner_id === currentUserId;
}

export function TemplateLibrary({
  projectId,
  isAdmin,
  currentUserId,
  brands = [],
  notify,
}: {
  projectId: number;
  isAdmin: boolean;
  currentUserId?: number;
  brands?: Brand[];
  notify?: (msg: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const base = `/projects/${projectId}`;
  const [section, setSection] = useState<'templates' | 'snippets'>('templates');
  const [templates, setTemplates] = useState<LibraryTemplate[]>([]);
  const [snippets, setSnippets] = useState<EmailSnippet[]>([]);
  const [mergeFields, setMergeFields] = useState<string[]>([]);
  const [dnaQuestions, setDnaQuestions] = useState<Record<string, string>>({});
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  // Filters
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [purposeFilter, setPurposeFilter] = useState('ALL');

  // Template create/edit modal
  const [editingTpl, setEditingTpl] = useState<LibraryTemplate | 'new' | null>(null);
  const [tplName, setTplName] = useState('');
  const [tplBrandId, setTplBrandId] = useState<string>('');
  const [tplPurpose, setTplPurpose] = useState<TemplatePurpose>('first_email');
  const [tplService, setTplService] = useState('');
  const [tplPrompt, setTplPrompt] = useState('');
  const [tplAvailability, setTplAvailability] = useState<TemplateAvailability>('project');
  const [tplDesc, setTplDesc] = useState('');
  const [tplSubject, setTplSubject] = useState('');
  const [tplPreviewText, setTplPreviewText] = useState('');
  const [tplHtml, setTplHtml] = useState('<p></p>');

  // Revision history modal
  const [historyTpl, setHistoryTpl] = useState<LibraryTemplate | null>(null);
  const [revisions, setRevisions] = useState<TemplateRevision[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Preview with company modal
  const [previewTpl, setPreviewTpl] = useState<LibraryTemplate | null>(null);
  const [previewLeadId, setPreviewLeadId] = useState<string>('');
  const [previewRevision, setPreviewRevision] = useState<string>('');
  const [previewData, setPreviewData] = useState<TemplatePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Snippet create/edit modal
  const [editingSnippet, setEditingSnippet] = useState<EmailSnippet | 'new' | null>(null);
  const [snipShortcut, setSnipShortcut] = useState('');
  const [snipTitle, setSnipTitle] = useState('');
  const [snipBody, setSnipBody] = useState('');
  const [snipAvailability, setSnipAvailability] = useState<TemplateAvailability>('project');
  const [loadError, setLoadError] = useState('');
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const loaded = loadedProject === projectId;
  const visibleTemplates = loaded ? templates : [];
  const visibleSnippets = loaded ? snippets : [];
  const activeReq = useRef<AbortController | null>(null);

  const loadAll = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const [tplRes, snipRes, leadRes] = await Promise.all([
        api<{ templates: LibraryTemplate[]; merge_fields: string[]; dna_questions?: Record<string, string> }>(
          base + '/templates',
          { signal: controller.signal },
        ),
        api<{ snippets: EmailSnippet[] }>(base + '/snippets', { signal: controller.signal }),
        api<{ leads: Lead[] }>(base + '/leads?page=1&page_size=50', {
          signal: controller.signal,
        }).catch(() => ({ leads: [] })),
      ]);
      if (activeReq.current !== controller) return;
      setTemplates(tplRes.templates || []);
      setMergeFields(tplRes.merge_fields || []);
      setDnaQuestions(tplRes.dna_questions || {});
      setSnippets(snipRes.snippets || []);
      setLeads(leadRes.leads || []);
      setLoadedProject(projectId);
      setLoadError('');
      setError('');
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [base, projectId]);

  useEffect(() => {
    void loadAll();
    return () => cancelRequest(activeReq);
  }, [loadAll]);

  const filteredTemplates = useMemo(
    () =>
      visibleTemplates.filter((t) => {
        if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
        if (purposeFilter !== 'ALL' && t.purpose !== purposeFilter) return false;
        return true;
      }),
    [templates, loaded, statusFilter, purposeFilter],
  );

  function openNewTemplate() {
    setEditingTpl('new');
    setTplName('');
    setTplBrandId(brands[0] ? String(brands[0].id) : '');
    setTplPurpose('first_email');
    setTplService('');
    setTplPrompt('');
    setTplAvailability('project');
    setTplDesc('');
    setTplSubject('');
    setTplPreviewText('');
    setTplHtml('<p>Hi {{contact_first_name|there}},</p><p></p>');
  }

  function openEditTemplate(t: LibraryTemplate) {
    setEditingTpl(t);
    setTplName(t.name);
    setTplBrandId(t.brand_id ? String(t.brand_id) : '');
    setTplPurpose(t.purpose);
    setTplService(t.service || '');
    setTplPrompt(t.ai_prompt || '');
    setTplAvailability(t.availability);
    setTplDesc(t.description || '');
    setTplSubject(t.subject);
    setTplPreviewText(t.preview_text || '');
    setTplHtml(t.html || '');
  }

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (readOnly) return;
    setBusy('save-tpl');
    setError('');
    try {
      const payload = {
        name: tplName,
        brand_id: tplBrandId ? Number(tplBrandId) : null,
        purpose: tplPurpose,
        service: tplService,
        ai_prompt: tplPrompt,
        availability: tplAvailability,
        description: tplDesc,
        subject: tplSubject,
        preview_text: tplPreviewText,
        html: tplHtml,
      };
      if (editingTpl === 'new') {
        const created = await api<LibraryTemplate>(base + '/templates', {
          method: 'POST',
          body: json(payload),
        });
        setTemplates((list) => [created, ...list]);
        notify?.('Template draft saved');
      } else if (editingTpl) {
        const updated = await api<LibraryTemplate>(base + '/templates/' + editingTpl.id, {
          method: 'PUT',
          body: json(payload),
        });
        setTemplates((list) => list.map((t) => (t.id === updated.id ? updated : t)));
        notify?.(
          editingTpl.status === 'APPROVED'
            ? `Saved new revision v${updated.revision}`
            : 'Template updated',
        );
      }
      setEditingTpl(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function transitionStatus(t: LibraryTemplate, action: 'approve' | 'retire') {
    if (readOnly) return;
    setBusy(action + '-' + t.id);
    setError('');
    try {
      const updated = await api<LibraryTemplate>(`${base}/templates/${t.id}/${action}`, {
        method: 'POST',
      });
      setTemplates((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      notify?.(action === 'approve' ? `Approved "${updated.name}"` : `Retired "${updated.name}"`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function openHistory(t: LibraryTemplate) {
    setHistoryTpl(t);
    setHistoryLoading(true);
    setRevisions([]);
    try {
      const res = await api<{ revisions: TemplateRevision[] }>(
        `${base}/templates/${t.id}/revisions`,
      );
      setRevisions(res.revisions || []);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function loadPreview(tpl: LibraryTemplate, leadIdStr: string, revStr: string) {
    if (!leadIdStr) {
      setPreviewData(null);
      return;
    }
    setPreviewLoading(true);
    try {
      const q = new URLSearchParams({ lead_id: leadIdStr });
      if (revStr) q.set('revision', revStr);
      const res = await api<TemplatePreviewResult>(
        `${base}/templates/${tpl.id}/preview?${q.toString()}`,
      );
      setPreviewData(res);
    } catch (err) {
      setError((err as Error).message);
      setPreviewData(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  function openPreview(t: LibraryTemplate) {
    setPreviewTpl(t);
    const defaultLead = leads[0] ? String(leads[0].id) : '';
    setPreviewLeadId(defaultLead);
    setPreviewRevision(String(t.revision));
    setPreviewData(null);
    if (defaultLead) void loadPreview(t, defaultLead, String(t.revision));
  }

  function openNewSnippet() {
    setEditingSnippet('new');
    setSnipShortcut('');
    setSnipTitle('');
    setSnipBody('');
    setSnipAvailability('project');
  }

  function openEditSnippet(s: EmailSnippet) {
    setEditingSnippet(s);
    setSnipShortcut(s.shortcut);
    setSnipTitle(s.title);
    setSnipBody(s.body);
    setSnipAvailability(s.availability);
  }

  async function saveSnippet(e: React.FormEvent) {
    e.preventDefault();
    if (readOnly) return;
    setBusy('save-snip');
    setError('');
    try {
      const payload = {
        shortcut: snipShortcut,
        title: snipTitle,
        body: snipBody,
        availability: snipAvailability,
      };
      if (editingSnippet === 'new') {
        const created = await api<EmailSnippet>(base + '/snippets', {
          method: 'POST',
          body: json(payload),
        });
        setSnippets((list) => [...list, created]);
        notify?.(`Snippet /${created.shortcut} created`);
      } else if (editingSnippet) {
        const updated = await api<EmailSnippet>(base + '/snippets/' + editingSnippet.id, {
          method: 'PUT',
          body: json(payload),
        });
        setSnippets((list) => list.map((s) => (s.id === updated.id ? updated : s)));
        notify?.(`Snippet /${updated.shortcut} saved`);
      }
      setEditingSnippet(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function deleteSnippet(s: EmailSnippet) {
    if (readOnly || !window.confirm(`Delete snippet /${s.shortcut}?`)) return;
    setBusy('del-snip-' + s.id);
    setError('');
    try {
      await api(base + '/snippets/' + s.id, { method: 'DELETE' });
      setSnippets((list) => list.filter((item) => item.id !== s.id));
      notify?.(`Deleted /${s.shortcut}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="c4-section">
      <PageHelp
        id={section === 'snippets' ? 'funnels:snippets' : 'funnels:templates'}
        role={isAdmin ? 'admin' : 'researcher'}
        compact
      />
      {error && <Alert>{error}</Alert>}

      <div className="c4-toolbar">
        <div className="c4-subtabs" role="group" aria-label="Library view">
          <TipButton
            type="button"
            tip={pageHelp['funnels:templates'].short}
            className={section === 'templates' ? 'is-active' : ''}
            onClick={() => setSection('templates')}
          >
            {loaded ? `Templates (${visibleTemplates.length})` : 'Templates'}
          </TipButton>
          <TipButton
            type="button"
            tip={pageHelp['funnels:snippets'].short}
            className={section === 'snippets' ? 'is-active' : ''}
            onClick={() => setSection('snippets')}
          >
            {loaded ? `Snippets (${visibleSnippets.length})` : 'Snippets'}
          </TipButton>
        </div>

        {section === 'templates' ? (
          <div className="c4-filters">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">All statuses</option>
              <option value="APPROVED">Approved</option>
              <option value="DRAFT">Draft</option>
              <option value="RETIRED">Retired</option>
            </select>
            <select
              aria-label="Filter by purpose"
              value={purposeFilter}
              onChange={(e) => setPurposeFilter(e.target.value)}
            >
              <option value="ALL">All purposes</option>
              {templatePurposes.map((p) => (
                <option key={p} value={p}>
                  {templatePurposeLabels[p]}
                </option>
              ))}
            </select>
            <ActionWithTip id="sequences.template_new">
              <button
                type="button"
                className="button primary small"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : 'Create a draft template'}
                onClick={openNewTemplate}
              >
                <Plus size={14} /> New template
              </button>
            </ActionWithTip>
          </div>
        ) : (
          <ActionWithTip id="sequences.snippet_new">
            <button
              type="button"
              className="button primary small"
              disabled={readOnly}
              title={readOnly ? readOnlyTip : 'Create a reusable snippet'}
              onClick={openNewSnippet}
            >
              <Plus size={14} /> New snippet
            </button>
          </ActionWithTip>
        )}
      </div>

      {loadError && loaded && (
        <ListLoadError what={section} error={loadError} onRetry={() => void loadAll()} />
      )}
      {loading && !loaded ? (
        <Spinner text={section === 'snippets' ? 'Loading snippets…' : 'Loading templates…'} />
      ) : loadError && !loaded ? (
        <ListLoadError what={section} error={loadError} onRetry={() => void loadAll()} />
      ) : section === 'templates' ? (
        filteredTemplates.length === 0 ? (
          loadError ? null : (
            <EmptyState title="No templates match">
              Create a draft template. A Manager approves it before BDAs and Sales see it in the
              composer.
            </EmptyState>
          )
        ) : (
          <DataTable
            label="Email templates"
            head={
              <>
                <th>Name</th>
                <th>Purpose</th>
                <th>Brand / Service</th>
                <th>Status</th>
                <th>Rev</th>
                <th>First-email check</th>
                <th>Availability</th>
                <th>Actions</th>
              </>
            }
          >
            {filteredTemplates.map((t) => {
              const statusTone =
                t.status === 'APPROVED'
                  ? 'positive'
                  : t.status === 'RETIRED'
                    ? 'negative'
                    : 'warning';
              const blockingMsgs = (t.first_email_problems ?? [])
                .filter((p) => p.severity === 'error')
                .map((p) => p.message);
              return (
                <tr key={t.id}>
                  <td data-label="Name">
                    <strong>{t.name}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t.subject}
                    </div>
                  </td>
                  <td data-label="Purpose">{templatePurposeLabels[t.purpose]}</td>
                  <td data-label="Brand / Service">
                    {t.brand_name || 'Any brand'}
                    {t.service ? ` · ${t.service}` : ''}
                  </td>
                  <td data-label="Status">
                    <Badge tone={statusTone}>{templateStatusLabels[t.status]}</Badge>
                  </td>
                  <td data-label="Rev">v{t.revision}</td>
                  <td data-label="First-email check">
                    {t.first_email_blocked ? (
                      <span title={blockingMsgs.join(' ')}>
                        <Badge tone="warning">Blocked ({blockingMsgs.length})</Badge>
                      </span>
                    ) : (
                      <Badge tone="positive">Ready</Badge>
                    )}
                  </td>
                  <td data-label="Availability">{templateAvailabilityLabels[t.availability]}</td>
                  <td data-label="Actions">
                    <div className="c4-row-actions">
                      <ActionWithTip id="sequences.template_preview">
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => openPreview(t)}
                        >
                          <Eye size={13} /> Preview
                        </button>
                      </ActionWithTip>
                      <ActionWithTip id="sequences.template_revisions">
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => void openHistory(t)}
                        >
                          <History size={13} /> Revisions
                        </button>
                      </ActionWithTip>
                      {canEditTemplate(t, isAdmin, currentUserId) && (
                        <ActionWithTip id="sequences.template_save">
                          <button
                            type="button"
                            className="text-button"
                            disabled={readOnly}
                            title={readOnly ? readOnlyTip : undefined}
                            onClick={() => openEditTemplate(t)}
                          >
                            <Pencil size={13} /> Edit
                          </button>
                        </ActionWithTip>
                      )}
                      {isAdmin && t.status !== 'APPROVED' && (
                        <ActionWithTip id="sequences.template_approve">
                          <button
                            type="button"
                            className="text-button"
                            title={readOnly ? readOnlyTip : undefined}
                            disabled={readOnly || Boolean(busy)}
                            onClick={() => void transitionStatus(t, 'approve')}
                          >
                            <CheckCircle2 size={13} /> Approve
                          </button>
                        </ActionWithTip>
                      )}
                      {isAdmin && t.status !== 'RETIRED' && (
                        <ActionWithTip id="sequences.template_retire">
                          <button
                            type="button"
                            className="text-button danger"
                            title={readOnly ? readOnlyTip : undefined}
                            disabled={readOnly || Boolean(busy)}
                            onClick={() => void transitionStatus(t, 'retire')}
                          >
                            <Archive size={13} /> Retire
                          </button>
                        </ActionWithTip>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )
      ) : visibleSnippets.length === 0 ? (
        loadError ? null : (
          <EmptyState title="No snippets yet">
            Save short reusable blocks and type / in the email composer to insert them.
          </EmptyState>
        )
      ) : (
        <DataTable
          label="Email snippets"
          head={
            <>
              <th>Shortcut</th>
              <th>Title</th>
              <th>Text</th>
              <th>Availability</th>
              <th>Owner</th>
              <th>Actions</th>
            </>
          }
        >
          {visibleSnippets.map((s) => (
            <tr key={s.id}>
              <td data-label="Shortcut">
                <code>/{s.shortcut}</code>
              </td>
              <td data-label="Title">
                <strong>{s.title}</strong>
              </td>
              <td data-label="Text" style={{ maxWidth: 340 }}>
                {s.body.length > 120 ? s.body.slice(0, 120) + '…' : s.body}
              </td>
              <td data-label="Availability">{templateAvailabilityLabels[s.availability]}</td>
              <td data-label="Owner">{s.owner_name}</td>
              <td data-label="Actions">
                <div className="c4-row-actions">
                  {canManageSnippet(s, isAdmin, currentUserId) && (
                    <>
                      <ActionWithTip id="sequences.snippet_save">
                        <button
                          type="button"
                          className="text-button"
                          disabled={readOnly}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => openEditSnippet(s)}
                        >
                          <Pencil size={13} /> Edit
                        </button>
                      </ActionWithTip>
                      <ActionWithTip id="sequences.snippet_delete">
                        <button
                          type="button"
                          className="text-button danger"
                          disabled={readOnly || Boolean(busy)}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => void deleteSnippet(s)}
                        >
                          <Trash2 size={13} /> Delete
                        </button>
                      </ActionWithTip>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </DataTable>
      )}

      {editingTpl && (
        <Modal
          title={editingTpl === 'new' ? 'New draft template' : `Edit template: ${editingTpl.name}`}
          onClose={() => !busy && setEditingTpl(null)}
          wide
        >
          <form className="form-stack" onSubmit={(e) => void saveTemplate(e)}>
            {editingTpl !== 'new' && editingTpl.status === 'APPROVED' && (
              <p className="muted" style={{ margin: 0 }}>
                Saving an Approved template creates revision v{editingTpl.revision + 1}. Earlier
                revisions stay readable in history and performance reports.
              </p>
            )}
            <div className="c4-grid-2">
              <label>
                Name
                <input
                  required
                  maxLength={100}
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                />
              </label>
              <label>
                Purpose
                <select
                  value={tplPurpose}
                  onChange={(e) => setTplPurpose(e.target.value as TemplatePurpose)}
                >
                  {templatePurposes.map((p) => (
                    <option key={p} value={p}>
                      {templatePurposeLabels[p]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Brand
                <select value={tplBrandId} onChange={(e) => setTplBrandId(e.target.value)}>
                  <option value="">Any brand</option>
                  {brands.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Service (optional)
                <input
                  maxLength={120}
                  value={tplService}
                  placeholder="e.g. Web Design & Development"
                  onChange={(e) => setTplService(e.target.value)}
                />
              </label>
              <label>
                Availability
                <select
                  value={tplAvailability}
                  onChange={(e) => setTplAvailability(e.target.value as TemplateAvailability)}
                >
                  <option value="project">Whole project</option>
                  <option value="me">Only me</option>
                </select>
              </label>
              <label>
                Description (optional)
                <input
                  maxLength={300}
                  value={tplDesc}
                  onChange={(e) => setTplDesc(e.target.value)}
                />
              </label>
            </div>
            <label>
              Subject
              <input
                required
                maxLength={200}
                value={tplSubject}
                onChange={(e) => setTplSubject(e.target.value)}
              />
            </label>
            <label>
              Preview text (optional)
              <input
                maxLength={200}
                value={tplPreviewText}
                onChange={(e) => setTplPreviewText(e.target.value)}
              />
            </label>
            <RichEmailEditor
              value={tplHtml}
              onChange={setTplHtml}
              projectId={projectId}
              mergeFields={mergeFields} dnaQuestions={dnaQuestions}
              snippets={snippets}
              readOnly={readOnly}
              readOnlyTip={readOnlyTip}
              onError={setError}
            />
            <label>
              Prompt for AI (optional)
              <textarea
                rows={3}
                maxLength={1000}
                value={tplPrompt}
                placeholder="Example: Open with what their website lacks, then offer one idea."
                onChange={(e) => setTplPrompt(e.target.value)}
              />
              <small>AI follows this each time someone opens the template in an email.</small>
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={Boolean(busy)}
                onClick={() => setEditingTpl(null)}
              >
                Cancel
              </button>
              <ActionWithTip id="sequences.template_save">
                <button type="submit" className="button primary" disabled={Boolean(busy)}>
                  {busy === 'save-tpl' ? 'Saving…' : 'Save template'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </Modal>
      )}

      {historyTpl && (
        <Modal
          title={`Revisions: ${historyTpl.name}`}
          onClose={() => setHistoryTpl(null)}
          wide
        >
          {historyLoading ? (
            <Spinner text="Loading revision history…" />
          ) : (
            <div className="c4-rev-list">
              {revisions.map((rev) => (
                <div className="c4-rev-card" key={rev.id}>
                  <div className="c4-rev-head">
                    <strong>
                      v{rev.revision} · {rev.name}
                    </strong>
                    <span className="muted">
                      {templateStatusLabels[rev.status]} · saved by {rev.saved_by} on{' '}
                      {date(rev.saved_at)}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 6 }}>
                    <strong>Subject:</strong> {rev.subject}
                  </div>
                  <iframe
                    className="c4-preview-frame"
                    style={{ minHeight: 140 }}
                    title={`Revision ${rev.revision}`}
                    sandbox=""
                    srcDoc={framed(rev.html)}
                  />
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {previewTpl && (
        <Modal
          title={`Preview: ${previewTpl.name}`}
          onClose={() => setPreviewTpl(null)}
          wide
        >
          <div className="c4-preview-box">
            <div className="c4-grid-2">
              <label>
                Company
                <select
                  value={previewLeadId}
                  onChange={(e) => {
                    setPreviewLeadId(e.target.value);
                    void loadPreview(previewTpl, e.target.value, previewRevision);
                  }}
                >
                  <option value="">Choose a company…</option>
                  {leads.map((l) => (
                    <option key={l.id} value={String(l.id)}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Revision
                <select
                  value={previewRevision}
                  onChange={(e) => {
                    setPreviewRevision(e.target.value);
                    void loadPreview(previewTpl, previewLeadId, e.target.value);
                  }}
                >
                  {Array.from({ length: previewTpl.revision }, (_, i) => previewTpl.revision - i).map(
                    (revNum) => (
                      <option key={revNum} value={String(revNum)}>
                        v{revNum}
                      </option>
                    ),
                  )}
                </select>
              </label>
            </div>
            {previewLoading ? (
              <Spinner text="Rendering preview…" />
            ) : previewData ? (
              <>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <strong>Subject:</strong> <span>{previewData.subject}</span>
                  <Badge>{previewData.word_count} words</Badge>
                  {previewData.contact_locked && (
                    <Badge tone="warning">Contact hidden until qualified</Badge>
                  )}
                  {previewData.is_first_email && previewData.first_email_blocked && (
                    <Badge tone="negative">Blocked by first-email rules</Badge>
                  )}
                </div>
                {previewData.missing_merge_fields.length > 0 && (
                  <Alert>
                    Missing fields on {previewData.lead_name}:{' '}
                    {previewData.missing_merge_fields.map((f) => `{{${f}}}`).join(', ')}
                  </Alert>
                )}
                {previewData.is_first_email && previewData.first_email_problems.length > 0 && (
                  <Alert>
                    First-email rules:{' '}
                    {previewData.first_email_problems.map((p) => p.message).join(' ')}
                  </Alert>
                )}
                <iframe
                  className="c4-preview-frame"
                  title="Template company preview"
                  sandbox=""
                  srcDoc={previewData.html}
                />
              </>
            ) : (
              <p className="muted">Choose a company above to preview merge fields.</p>
            )}
          </div>
        </Modal>
      )}

      {editingSnippet && (
        <Modal
          title={editingSnippet === 'new' ? 'New snippet' : `Edit snippet /${editingSnippet.shortcut}`}
          onClose={() => !busy && setEditingSnippet(null)}
        >
          <form className="form-stack" onSubmit={(e) => void saveSnippet(e)}>
            <p className="muted" style={{ margin: 0 }}>
              <Sparkles size={13} /> Type <code>/{snipShortcut || 'shortcut'}</code> in the email
              composer to insert this block.
            </p>
            <div className="c4-grid-2">
              <label>
                Shortcut (no slash)
                <input
                  required
                  maxLength={32}
                  placeholder="e.g. intro"
                  value={snipShortcut}
                  onChange={(e) => setSnipShortcut(e.target.value)}
                />
              </label>
              <label>
                Availability
                <select
                  value={snipAvailability}
                  onChange={(e) => setSnipAvailability(e.target.value as TemplateAvailability)}
                >
                  <option value="project">Whole project</option>
                  <option value="me">Only me</option>
                </select>
              </label>
            </div>
            <label>
              Title
              <input
                required
                maxLength={100}
                value={snipTitle}
                onChange={(e) => setSnipTitle(e.target.value)}
              />
            </label>
            <label>
              Text
              <textarea
                required
                rows={4}
                maxLength={2000}
                value={snipBody}
                onChange={(e) => setSnipBody(e.target.value)}
              />
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={Boolean(busy)}
                onClick={() => setEditingSnippet(null)}
              >
                Cancel
              </button>
              <ActionWithTip id="sequences.snippet_save">
                <button type="submit" className="button primary" disabled={Boolean(busy)}>
                  {busy === 'save-snip' ? 'Saving…' : 'Save snippet'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
