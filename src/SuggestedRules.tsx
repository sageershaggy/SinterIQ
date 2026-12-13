import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, Pencil, RefreshCw, Sparkles, X } from 'lucide-react';
import type {
  RuleSuggestionBasisSummary,
  RuleSuggestionItem,
  RuleSuggestionsResponse,
  SuggestionBasis,
} from '../shared/rule-suggestions';
import type { User } from '../shared/types';
import { api, json } from './api';
import { Alert, Spinner } from './ui';
import './SuggestedRules.css';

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
  user,
  notify,
}: {
  projectId: number;
  user: User;
  notify: (text: string) => void;
}) {
  const base = '/projects/' + projectId + '/training/suggestions';
  const isManager = user.role === 'admin';

  const [data, setData] = useState<RuleSuggestionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setEditingId(null);
    setExpandedIds({});
    api<RuleSuggestionsResponse>(base)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [base]);

  async function refresh() {
    setBusy('refresh');
    setError('');
    try {
      const res = await api<RuleSuggestionsResponse>(base + '/refresh', { method: 'POST' });
      setData(res);
      setEditingId(null);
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
        current
          ? { ...current, items: current.items.filter((item) => item.id !== id) }
          : current,
      );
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
          <span className="eyebrow">OUTCOME PATTERNS</span>
          <h2 id="suggested-rules-title">
            Suggested rules {items.length > 0 && <span>{items.length}</span>}
          </h2>
        </div>
        {isManager && (
          <button
            type="button"
            className="button secondary"
            disabled={!!busy || loading}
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
        )}
      </div>
      <p className="muted suggested-rules-intro">
        Patterns from your project outcomes. Suggestions never change published rules on their own.
      </p>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading suggested rules…" />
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
                  <div className="suggested-card-list">
                    {basisItems.map((item) => {
                      const isExpanded = Boolean(expandedIds[item.id]);
                      const isEditing = editingId === item.id;
                      return (
                        <article className="suggested-card" key={item.id}>
                          <div className="suggested-card-top">
                            <span
                              className={
                                'suggested-kind-pill ' +
                                (item.kind === 'EXCLUSION' ? 'is-exclusion' : 'is-criterion')
                              }
                            >
                              <Sparkles size={12} aria-hidden="true" />
                              {item.kind === 'EXCLUSION' ? 'Exclusion' : 'Criterion'}
                            </span>
                          </div>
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
                                <button
                                  type="submit"
                                  className="button primary"
                                  disabled={!!busy}
                                >
                                  {busy === 'edit:' + item.id ? <Spinner /> : 'Save'}
                                </button>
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
                          <div className="suggested-card-footer">
                            <button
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
                            </button>
                            {isManager && !isEditing && (
                              <div className="suggested-card-actions">
                                <button
                                  type="button"
                                  className="button secondary"
                                  disabled={!!busy}
                                  onClick={() => {
                                    setEditingId(item.id);
                                    setEditText(item.rule_text);
                                    setError('');
                                  }}
                                >
                                  <Pencil size={13} aria-hidden="true" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="button secondary"
                                  disabled={!!busy}
                                  onClick={() => void dismiss(item.id)}
                                >
                                  <X size={14} aria-hidden="true" />
                                  Dismiss
                                </button>
                              </div>
                            )}
                          </div>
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
                        </article>
                      );
                    })}
                  </div>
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
