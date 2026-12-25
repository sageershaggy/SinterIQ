import { TipButton } from './ui/InfoTip';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, Check, Clock, GitMerge, XCircle } from 'lucide-react';
import type {
  DuplicateLeadSummary,
  DuplicatePair,
  DuplicatesResponse,
  MergePreview,
  MergeResult,
  MergeableField,
} from '../shared/duplicates';
import type { Role } from '../shared/roles';
import { api, cancelRequest, date, endRequest, json, startRequest } from './api';
import { ActionWithTip, Alert, DataTable, ListLoadError, PageHeader, Spinner } from './ui';
import './Duplicates.css';
import './WorkspaceLists.css';

function CrossProjectWarning({ lead }: { lead: DuplicateLeadSummary }) {
  if (!lead.other_projects.length) return null;
  return (
    <span
      className="dup-cross-badge"
      title="This website domain also exists in another project you can access."
    >
      <AlertTriangle size={12} />
      Also in {lead.other_projects.map((p) => p.name).join(', ')}
    </span>
  );
}

export function Duplicates({
  projectId,
  userRole,
  readOnly = false,
}: {
  projectId: number;
  userRole: Role;
  readOnly?: boolean;
}) {
  const isManager = userRole === 'admin';
  const [rawData, setData] = useState<DuplicatesResponse>({ pairs: [], later_count: 0 });
  const [includeLater, setIncludeLater] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedScope, setLoadedScope] = useState('');
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const currentScope = `${projectId}:${includeLater ? '1' : '0'}`;
  const loaded = loadedScope === currentScope;
  const sameProject = loadedScope.startsWith(`${projectId}:`);
  const data = loaded ? rawData : { pairs: [], later_count: sameProject ? rawData.later_count : 0 };

  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [choices, setChoices] = useState<Partial<Record<MergeableField, 'keep' | 'drop'>>>({});
  const [merging, setMerging] = useState(false);
  const activeReq = useRef<AbortController | null>(null);

  const loadPairs = useCallback(async () => {
    const controller = startRequest(activeReq);
    const scope = `${projectId}:${includeLater ? '1' : '0'}`;
    setLoading(true);
    setLoadError('');
    try {
      const qs = includeLater ? '?include_later=1' : '';
      const res = await api<DuplicatesResponse>(`/projects/${projectId}/duplicates${qs}`, {
        signal: controller.signal,
      });
      if (activeReq.current !== controller) return;
      setData(res);
      setLoadedScope(scope);
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [projectId, includeLater]);

  useEffect(() => {
    void loadPairs();
    return () => cancelRequest(activeReq);
  }, [loadPairs]);

  async function decide(pair: DuplicatePair, decision: 'DIFFERENT' | 'LATER') {
    if (readOnly) return;
    setError('');
    setNotice('');
    try {
      await api(`/projects/${projectId}/duplicates/decision`, {
        method: 'POST',
        body: json({
          lead_a_id: pair.lead_a.id,
          lead_b_id: pair.lead_b.id,
          decision,
        }),
      });
      setNotice(
        decision === 'DIFFERENT'
          ? 'Marked as different companies. This pair will not be shown again.'
          : 'Moved to Decide later.',
      );
      await loadPairs();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function openMergePreview(keepId: number, dropId: number) {
    if (!isManager) return;
    setPreviewLoading(true);
    setError('');
    setNotice('');
    try {
      const res = await api<MergePreview>(
        `/projects/${projectId}/duplicates/merge-preview?keep_id=${keepId}&drop_id=${dropId}`,
      );
      setPreview(res);
      const defaults: Partial<Record<MergeableField, 'keep' | 'drop'>> = {};
      for (const f of res.fields) {
        defaults[f.field] = f.default_choice;
      }
      setChoices(defaults);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function confirmMerge() {
    if (!preview || !isManager || readOnly) return;
    setMerging(true);
    setError('');
    try {
      const res = await api<MergeResult>(`/projects/${projectId}/duplicates/merge`, {
        method: 'POST',
        body: json({
          keep_id: preview.keep.id,
          preview_version: preview.preview_version,
          drop_id: preview.drop.id,
          confirm: true,
          field_choices: choices,
        }),
      });
      setPreview(null);
      setNotice(`Merged "${preview.drop.name}" into "${preview.keep.name}" (#${res.kept_id}).`);
      await loadPairs();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMerging(false);
    }
  }

  return (
    <section className="dup-page">
      <PageHeader
        icon={<GitMerge size={20} />}
        object="Companies"
        title="Possible duplicates"
        helpId="duplicates"
        helpRole={userRole}
        meta="Matches by website, name, business email domain or phone. Each merge needs your approval."
        actions={
          data.later_count > 0 && (
            <label className="dup-toggle">
              <input
                type="checkbox"
                checked={includeLater}
                onChange={(e) => setIncludeLater(e.target.checked)}
              />
              <span>Show decided later ({data.later_count})</span>
            </label>
          )
        }
      />

      {error && <Alert>{error}</Alert>}
      {loadError && loaded && data.pairs.length > 0 && (
        <ListLoadError
          what="possible duplicates"
          error={loadError}
          onRetry={() => void loadPairs()}
        />
      )}
      {notice && (
        <div className="dup-notice" role="status">
          <Check size={16} />
          <span>{notice}</span>
        </div>
      )}

      {previewLoading && <Spinner text="Preparing merge preview…" />}

      {preview && (
        <div className="dup-panel dup-merge-panel">
          <div className="dup-merge-head">
            <div>
              <h3>Merge preview</h3>
              <p className="dup-subtitle">
                Keeping <strong>{preview.keep.name}</strong> (added {date(preview.keep.created_at)})
                and removing <strong>{preview.drop.name}</strong> (added{' '}
                {date(preview.drop.created_at)}). Suppression records are always kept.
              </p>
            </div>
            <div className="dup-header-actions">
              <TipButton
                tip="Switch which company record will be kept."
                type="button"
                className="dup-btn"
                onClick={() => void openMergePreview(preview.drop.id, preview.keep.id)}
              >
                <ArrowLeftRight size={14} />
                Swap surviving company
              </TipButton>
              <button type="button" className="dup-btn" onClick={() => setPreview(null)}>
                Cancel
              </button>
            </div>
          </div>

          <div className="dup-moves-box">
            <h4>What moves from {preview.drop.name}</h4>
            <ul>
              {preview.deleted_intro_services.map(service => (
                <li key={service}>
                  {service} — {preview.keep.name} keeps its intro video. The other video will be
                  deleted, its links will stop working and any current reply using it will be retired.
                </li>
              ))}
              {preview.supersede_drop_video && (
                <li>
                  The surviving company's video stays current. The other video moves to its history.
                </li>
              )}
              <li>Contacts: {preview.moves.contacts}</li>
              <li>Sent emails: {preview.moves.emails}</li>
              <li>Replies: {preview.moves.incoming_messages}</li>
              <li>Calls: {preview.moves.calls}</li>
              <li>Comments: {preview.moves.comments}</li>
              <li>Research & checks: {preview.moves.research}</li>
              <li>DNA sources & runs: {preview.moves.dna_sources}</li>
              <li>Stage history events: {preview.moves.stage_history}</li>
              <li>
                Sales hand-off:{' '}
                {preview.moves.handoff
                  ? 'Moves to surviving record'
                  : preview.moves.handoff_conflict
                    ? 'Both have a hand-off (surviving kept; other note saved as a comment)'
                    : 'None'}
              </li>
              <li>
                Deal:{' '}
                {preview.moves.deal
                  ? 'Moves to surviving record'
                  : preview.moves.deal_conflict
                    ? 'Both have a deal (surviving deal kept)'
                    : 'None'}
              </li>
              {(preview.moves.tasks > 0 || preview.moves.sequence_tasks > 0) && (
                <li>Tasks: {preview.moves.tasks + preview.moves.sequence_tasks}</li>
              )}
            </ul>
          </div>

          <h4>Choose values where both records have one</h4>
          <DataTable
            label="Merge preview"
            className="workspace-list dup-table"
            head={
              <>
                <th>Field</th>
                <th>Surviving ({preview.keep.name})</th>
                <th>Other ({preview.drop.name})</th>
              </>
            }
          >
            {preview.fields
              .filter((f) => f.keep_display || f.drop_display)
              .map((f) => (
                <tr key={f.field} className={f.conflict ? 'is-conflict' : ''}>
                  <td data-label="Field">
                    <strong>{f.label}</strong>
                    {(f.fixed_on_keep || f.fixed_on_drop) && (
                      <span className="dup-meta"> (fixed)</span>
                    )}
                  </td>
                  <td data-label="Surviving">
                    <label className="dup-radio">
                      <input
                        type="radio"
                        name={`merge-${f.field}`}
                        checked={(choices[f.field] ?? f.default_choice) === 'keep'}
                        disabled={f.fixed_on_keep || f.fixed_on_drop}
                        onChange={() => setChoices({ ...choices, [f.field]: 'keep' })}
                      />
                      <span>{f.keep_display || '—'}</span>
                    </label>
                  </td>
                  <td data-label="Other">
                    <label className="dup-radio">
                      <input
                        type="radio"
                        name={`merge-${f.field}`}
                        checked={(choices[f.field] ?? f.default_choice) === 'drop'}
                        disabled={f.fixed_on_keep || f.fixed_on_drop || !f.drop_display}
                        onChange={() => setChoices({ ...choices, [f.field]: 'drop' })}
                      />
                      <span>{f.drop_display || '—'}</span>
                    </label>
                  </td>
                </tr>
              ))}
          </DataTable>

          <div className="dup-merge-footer">
            <ActionWithTip id="duplicates.merge_confirm">
              <button
                type="button"
                className="dup-btn dup-btn-primary"
                disabled={readOnly || merging}
                onClick={() => void confirmMerge()}
              >
                <GitMerge size={14} />
                {merging ? 'Merging…' : 'Confirm merge'}
              </button>
            </ActionWithTip>
            <button type="button" className="dup-btn" onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {loading && !loaded ? (
        <Spinner text="Checking for possible duplicates…" />
      ) : loadError && data.pairs.length === 0 ? (
        <ListLoadError
          what="possible duplicates"
          error={loadError}
          onRetry={() => void loadPairs()}
        />
      ) : !loaded ? null : data.pairs.length === 0 ? (
        <div className="dup-panel dup-empty">
          <p>No possible duplicates found in this project.</p>
        </div>
      ) : (
        <div className="dup-panel">
          <DataTable
            label="Possible duplicates"
            className="workspace-list dup-table"
            head={
              <>
                <th>Older company</th>
                <th>Newer company</th>
                <th>Why flagged</th>
                <th>Actions</th>
              </>
            }
          >
            {data.pairs.map((pair) => (
              <tr key={`${pair.lead_a.id}-${pair.lead_b.id}`}>
                <td data-label="Older company">
                  <div className="dup-company-cell">
                    <strong>{pair.lead_a.name}</strong>
                    <span className="dup-meta">
                      {[pair.lead_a.website, pair.lead_a.country].filter(Boolean).join(' · ') ||
                        `Added ${date(pair.lead_a.created_at)}`}
                    </span>
                    <CrossProjectWarning lead={pair.lead_a} />
                  </div>
                </td>
                <td data-label="Newer company">
                  <div className="dup-company-cell">
                    <strong>{pair.lead_b.name}</strong>
                    <span className="dup-meta">
                      {[pair.lead_b.website, pair.lead_b.country].filter(Boolean).join(' · ') ||
                        `Added ${date(pair.lead_b.created_at)}`}
                    </span>
                    <CrossProjectWarning lead={pair.lead_b} />
                  </div>
                </td>
                <td data-label="Why flagged">
                  <span className="dup-reason-badge">{pair.reason_label}</span>
                  {pair.detail && <div className="dup-meta">{pair.detail}</div>}
                </td>
                <td data-label="Actions">
                  <div className="dup-actions">
                    {isManager && !readOnly && (
                      <ActionWithTip id="duplicates.merge_preview">
                        <button
                          type="button"
                          className="dup-btn dup-btn-primary"
                          onClick={() => void openMergePreview(pair.lead_a.id, pair.lead_b.id)}
                        >
                          <GitMerge size={14} />
                          Same company — merge
                        </button>
                      </ActionWithTip>
                    )}
                    {!readOnly && (
                      <>
                        <ActionWithTip id="duplicates.different">
                          <button
                            type="button"
                            className="dup-btn"
                            onClick={() => void decide(pair, 'DIFFERENT')}
                          >
                            <XCircle size={14} />
                            Different companies
                          </button>
                        </ActionWithTip>
                        {pair.decision !== 'LATER' && (
                          <ActionWithTip id="duplicates.later">
                            <button
                              type="button"
                              className="dup-btn"
                              onClick={() => void decide(pair, 'LATER')}
                            >
                              <Clock size={14} />
                              Decide later
                            </button>
                          </ActionWithTip>
                        )}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
    </section>
  );
}
