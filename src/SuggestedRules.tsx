import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, Pencil, RefreshCw, Sparkles, X } from 'lucide-react';
import type {
  ApproveSuggestionsResponse,
  RuleSuggestionBasisSummary,
  RuleSuggestionItem,
  RuleSuggestionsResponse,
  SuggestionBasis,
} from '../shared/rule-suggestions';
import type { User } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, DataTable, ListLoadError, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './SuggestedRules.css';
import './WorkspaceLists.css';

function basisMeta(basis: SuggestionBasis) {
  if (basis === 'WON_VS_LOST') {
    return {
      title: 'Won vs lost',
      positiveLabel: 'Won',
      negativeLabel: 'Lost',
      notReady: (b: RuleSuggestionBasisSummary) =>
        `Not enough outcomes yet: ${b.positive} won and ${b.negative} lost. Each side needs ${b.need_per_side}.`,
    };
  }
  return {
    title: 'Replied vs not a fit',
    positiveLabel: 'Replied',
    negativeLabel: 'Not a fit',
    notReady: (b: RuleSuggestionBasisSummary) =>
      `Not enough outcomes yet: ${b.positive} replied and ${b.negative} not a fit. Each side needs ${b.need_per_side}.`,
  };
}

function evidenceLine(item: RuleSuggestionItem): string {
  const meta = basisMeta(item.basis);
  return `${meta.positiveLabel} ${item.with_positive} of ${item.total_positive} · ${meta.negativeLabel} ${item.with_negative} of ${item.total_negative}`;
}

export function SuggestedRules({
  projectId,
  projectRevision,
  user,
  onApproved,
  notify,
}: {
  projectId: number;
  projectRevision: number;
  user: User;
  onApproved: () => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const base = '/projects/' + projectId + '/training/suggestions';
  const isManager = user.role === 'admin';

  const [rawData, setData] = useState<RuleSuggestionsResponse | null>(null);
  const [loadedBase, setLoadedBase] = useState('');
  const data = loadedBase === base ? rawData : null;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [loadError, setLoadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setEditingId(null);
    setExpandedIds({});
    setSelectedIds([]);
    api<RuleSuggestionsResponse>(base)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoadedBase(base);
        }
      })
      .catch((e) => {
        if (!cancelled) setLoadError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [base, retryKey]);

  async function refresh() {
    setBusy('refresh');
    setError('');
    try {
      const res = await api<RuleSuggestionsResponse>(base + '/refresh', { method: 'POST' });
      setData(res);
      setLoadedBase(base);
      setEditingId(null);
      const validIds = new Set(res.items.map((item) => item.id));
      setSelectedIds((current) => current.filter((id) => validIds.has(id)));
      notify(
        res.items.length === 0
          ? 'Suggestions refreshed. No rules met the threshold.'
          : res.items.length === 1
            ? 'Suggestions refreshed: 1 rule suggested.'
            : `Suggestions refreshed: ${res.items.length} rules suggested.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  function toggleSelect(id: number) {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  }

  async function approveSelected() {
    if (selectedIds.length === 0) return;
    setBusy('approve');
    setError('');
    try {
      const res = await api<ApproveSuggestionsResponse>(base + '/approve', {
        method: 'POST',
        body: json({ ids: selectedIds, revision: projectRevision }),
      });
      const handled = new Set(selectedIds);
      setData((current) =>
        current
          ? { ...current, items: current.items.filter((item) => !handled.has(item.id)) }
          : current,
      );
      setSelectedIds([]);
      if (editingId !== null && handled.has(editingId)) setEditingId(null);
      onApproved();
      if (res.approved > 0 && res.skipped.length > 0) {
        notify(
          `Approved ${res.approved} ${res.approved === 1 ? 'rule' : 'rules'} (${res.skipped.length} already in the rubric).`,
        );
      } else if (res.approved > 0) {
        notify(
          `Approved ${res.approved} ${res.approved === 1 ? 'rule' : 'rules'}. Publish version ${(res.project.active_version || 0) + 1} when ready.`,
        );
      } else {
        notify('Selected rules were already in the rubric.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function saveEdit(e: FormEvent, id: number) {
    e.preventDefault();
    const trimmed = editText.replace(/[\r\n]+/g, ' ').trim();
    if (!trimmed) {
      setError('Enter a rule sentence.');
      return;
    }
    setBusy('edit:' + id);
    setError('');
    try {
      const updated = await api<RuleSuggestionItem>(base + '/' + id, {
        method: 'PUT',
        body: json({ rule_text: trimmed }),
      });
      setData((current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) => (item.id === id ? updated : item)),
            }
          : current,
      );
      setEditingId(null);
      notify('Suggested rule wording updated.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function dismiss(id: number) {
    setBusy('dismiss:' + id);
    setError('');
    try {
      await api<RuleSuggestionItem>(base + '/' + id + '/dismiss', { method: 'POST' });
      setData((current) =>
        current ? { ...current, items: current.items.filter((item) => item.id !== id) } : current,
      );
      setSelectedIds((current) => current.filter((entry) => entry !== id));
      if (editingId === id) setEditingId(null);
      notify('Suggested rule dismissed.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  function toggleCompanies(id: number) {
    setExpandedIds((current) => ({ ...current, [id]: !current[id] }));
  }

  const bases = data?.bases ?? [];
  const items = data?.items ?? [];

  return (
    <section className="panel suggested-rules-panel" aria-labelledby="suggested-rules-title">
      <div className="section-title suggested-rules-head">
        <div>
          <h2 id="suggested-rules-title">
            Suggested rules {items.length > 0 && <span>{items.length}</span>}
          </h2>
        </div>
        {isManager && (
          <div className="suggested-rules-head-actions">
            {items.length > 0 && (
              <ActionWithTip id="training.suggestions_approve">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || !!busy || loading || selectedIds.length === 0}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => void approveSelected()}
                >
                  {busy === 'approve' ? (
                    <Spinner text="Approving…" />
                  ) : (
                    <>Approve selected ({selectedIds.length})</>
                  )}
                </button>
              </ActionWithTip>
            )}
            <ActionWithTip id="training.suggestions_refresh">
              <button
                type="button"
                className="button secondary"
                disabled={readOnly || !!busy || loading}
                title={readOnly ? readOnlyTip : undefined}
                onClick={refresh}
              >
                {busy === 'refresh' ? (
                  <Spinner text="Refreshing…" />
                ) : (
                  <>
                    <RefreshCw size={15} />
                    Refresh suggestions
                  </>
                )}
              </button>
            </ActionWithTip>
          </div>
        )}
      </div>
      <p className="muted suggested-rules-intro">
        Patterns from your project outcomes. Suggestions never change published rules on their own.
      </p>
      {error && <Alert>{error}</Alert>}
      {loadError && data && (
        <ListLoadError
          what="suggested rules"
          error={loadError}
          onRetry={() => setRetryKey((n) => n + 1)}
        />
      )}
      {loading && !data ? (
        <Spinner text="Loading suggested rules…" />
      ) : loadError && !data ? (
        <ListLoadError
          what="suggested rules"
          error={loadError}
          onRetry={() => setRetryKey((n) => n + 1)}
        />
      ) : (
        <div className="suggested-rules-bases">
          {bases.map((basisSummary) => {
            const meta = basisMeta(basisSummary.basis);
            const basisItems = items.filter((item) => item.basis === basisSummary.basis);
            return (
              <div className="suggested-basis-block" key={basisSummary.basis}>
                <div className="suggested-basis-header">
                  <h3>{meta.title}</h3>
                  <span className="suggested-basis-counts">
                    {meta.positiveLabel}: {basisSummary.positive} · {meta.negativeLabel}:{' '}
                    {basisSummary.negative}
                  </span>
                </div>
                {!basisSummary.ready ? (
                  <p className="suggested-not-ready">{meta.notReady(basisSummary)}</p>
                ) : basisItems.length === 0 ? (
                  <p className="muted suggested-empty">
                    No suggested rules yet.
                    {isManager ? ' Click Refresh suggestions to check current outcomes.' : ''}
                  </p>
                ) : (
                  <DataTable
                    className="workspace-list"
                    label={meta.title}
                    head={
                      <>
                        <th>Type</th>
                        <th>Rule and evidence</th>
                        <th>Actions</th>
                      </>
                    }
                  >
                    {basisItems.map((item) => {
                      const isExpanded = Boolean(expandedIds[item.id]);
                      const isEditing = editingId === item.id;
                      return (
                        <tr key={item.id}>
                          <td data-label="Type">
                            <div className="suggested-card-top">
                              {isManager && (
                                <input
                                  type="checkbox"
                                  className="suggested-select-box"
                                  checked={selectedIds.includes(item.id)}
                                  disabled={readOnly || !!busy}
                                  title={readOnly ? readOnlyTip : undefined}
                                  aria-label={'Select rule: ' + item.rule_text}
                                  onChange={() => toggleSelect(item.id)}
                                />
                              )}
                              <Badge tone={item.kind === 'EXCLUSION' ? 'warning' : 'neutral'}>
                                <Sparkles size={12} aria-hidden="true" />
                                {item.kind === 'EXCLUSION' ? 'Exclusion' : 'Criterion'}
                              </Badge>
                            </div>
                          </td>
                          <td className="rule-evidence" data-label="Rule and evidence">
                            <div>
                              {isEditing && isManager ? (
                                <form
                                  className="suggested-edit-form"
                                  onSubmit={(e) => void saveEdit(e, item.id)}
                                >
                                  <input
                                    type="text"
                                    value={editText}
                                    onChange={(e) => setEditText(e.target.value)}
                                    maxLength={800}
                                    required
                                    aria-label="Rule text"
                                    autoFocus
                                  />
                                  <div className="suggested-edit-actions">
                                    <TipButton
                                      tip="Save changes to the proposed rule."
                                      type="submit"
                                      className="button primary"
                                      disabled={!!busy}
                                    >
                                      {busy === 'edit:' + item.id ? <Spinner /> : 'Save'}
                                    </TipButton>
                                    <button
                                      type="button"
                                      className="button secondary"
                                      disabled={!!busy}
                                      onClick={() => setEditingId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </form>
                              ) : (
                                <p className="suggested-rule-text">{item.rule_text}</p>
                              )}
                              <p className="suggested-evidence">{evidenceLine(item)}</p>
                              {isExpanded && (
                                <div className="suggested-companies-box">
                                  <div>
                                    <strong>
                                      {meta.positiveLabel} ({item.companies.positive.length})
                                    </strong>
                                    {item.companies.positive.length > 0 ? (
                                      <ul>
                                        {item.companies.positive.map((company) => (
                                          <li key={company.id}>{company.name}</li>
                                        ))}
                                      </ul>
                                    ) : (
                                      <p className="muted">None</p>
                                    )}
                                  </div>
                                  <div>
                                    <strong>
                                      {meta.negativeLabel} ({item.companies.negative.length})
                                    </strong>
                                    {item.companies.negative.length > 0 ? (
                                      <ul>
                                        {item.companies.negative.map((company) => (
                                          <li key={company.id}>{company.name}</li>
                                        ))}
                                      </ul>
                                    ) : (
                                      <p className="muted">None</p>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>
                          <td data-label="Actions">
                            {' '}
                            <div className="suggested-card-footer">
                              <TipButton
                                tip="Show or hide evidence for this suggestion."
                                type="button"
                                className="text-button suggested-companies-toggle"
                                aria-expanded={isExpanded}
                                onClick={() => toggleCompanies(item.id)}
                              >
                                {isExpanded ? (
                                  <ChevronDown size={14} aria-hidden="true" />
                                ) : (
                                  <ChevronRight size={14} aria-hidden="true" />
                                )}
                                Show companies
                              </TipButton>
                              {isManager && !isEditing && (
                                <div className="suggested-card-actions">
                                  <TipButton
                                    tip="Edit the proposed rule before approval."
                                    type="button"
                                    className="button secondary"
                                    disabled={readOnly || !!busy}
                                    title={readOnly ? readOnlyTip : undefined}
                                    onClick={() => {
                                      setEditingId(item.id);
                                      setEditText(item.rule_text);
                                      setError('');
                                    }}
                                  >
                                    <Pencil size={13} aria-hidden="true" />
                                    Edit
                                  </TipButton>
                                  <ActionWithTip id="training.suggestions_dismiss">
                                    <button
                                      type="button"
                                      className="button secondary"
                                      disabled={readOnly || !!busy}
                                      title={readOnly ? readOnlyTip : undefined}
                                      onClick={() => void dismiss(item.id)}
                                    >
                                      <X size={14} aria-hidden="true" />
                                      Dismiss
                                    </button>
                                  </ActionWithTip>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </DataTable>
                )}
                {basisSummary.basis === 'REPLIED_VS_NOT_A_FIT' && (
                  <p className="fine-print suggested-basis-note">
                    Learned from your own checks. Confirm before approving
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
