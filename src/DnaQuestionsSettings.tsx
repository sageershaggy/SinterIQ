import { ProjectChip } from './ProjectBadge';
import { TipButton } from './ui/InfoTip';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, HelpCircle, Plus, Trash2 } from 'lucide-react';
import {
  DNA_MAX_ACTIVE_QUESTIONS,
  DNA_MAX_GUIDANCE_LEN,
  DNA_MAX_QUESTION_LEN,
  type DnaQuestion,
} from '../shared/dna';
import type { Project } from '../shared/types';
import { api, cancelRequest, endRequest, json, startRequest } from './api';
import { ActionWithTip, Alert, Badge, ListLoadError, PageHelp, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './DnaQuestionsSettings.css';

interface QuestionDraft {
  question: string;
  guidance: string;
  project_id: number | null;
}

export function DnaQuestionsSettings({
  projects,
  notify,
}: {
  projects: Project[];
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [allQuestions, setQuestions] = useState<DnaQuestion[]>([]);
  // Reordering submits every displayed ID. Keep archived questions out of the editable list.
  const activeProjectIds = new Set(projects.filter((p) => !p.archived_at).map((p) => p.id));
  const questions = allQuestions.filter(
    (q) => q.project_id === null || activeProjectIds.has(q.project_id),
  );
  const [limit, setLimit] = useState(DNA_MAX_ACTIVE_QUESTIONS);
  const [drafts, setDrafts] = useState<Record<number, QuestionDraft>>({});
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const activeReq = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState('');
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [newQuestion, setNewQuestion] = useState('');
  const [newGuidance, setNewGuidance] = useState('');
  const [newProjectId, setNewProjectId] = useState<string>('');

  function syncDrafts(list: DnaQuestion[]) {
    setDrafts(
      Object.fromEntries(
        list.map((q) => [
          q.id,
          { question: q.question, guidance: q.guidance, project_id: q.project_id },
        ]),
      ),
    );
  }

  const load = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const data = await api<{ questions: DnaQuestion[]; limit: number }>('/dna-questions', {
        signal: controller.signal,
      });
      if (activeReq.current !== controller) return;
      setQuestions(data.questions);
      setLimit(data.limit || DNA_MAX_ACTIVE_QUESTIONS);
      syncDrafts(data.questions);
      setLoaded(true);
      setLoadError('');
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => cancelRequest(activeReq);
  }, [load]);

  const activeWorkspaceCount = questions.filter((q) => q.active && q.project_id === null).length;

  async function saveQuestion(q: DnaQuestion) {
    const draft = drafts[q.id];
    if (!draft) return;
    const trimmed = draft.question.trim();
    if (!trimmed) {
      setError('Enter a question.');
      return;
    }
    setBusy('save-' + q.id);
    setError('');
    try {
      const res = await api<{ question: DnaQuestion }>('/dna-questions/' + q.id, {
        method: 'PUT',
        body: json({
          question: trimmed,
          guidance: draft.guidance.trim(),
          ...(q.built_in ? {} : { project_id: draft.project_id }),
        }),
      });
      setQuestions((current) =>
        current.map((item) => (item.id === res.question.id ? res.question : item)),
      );
      setDrafts((current) => ({
        ...current,
        [res.question.id]: {
          question: res.question.question,
          guidance: res.question.guidance,
          project_id: res.question.project_id,
        },
      }));
      notify('DNA question saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function toggleActive(q: DnaQuestion) {
    setBusy('toggle-' + q.id);
    setError('');
    try {
      const res = await api<{ question: DnaQuestion }>('/dna-questions/' + q.id, {
        method: 'PUT',
        body: json({ active: !q.active }),
      });
      setQuestions((current) =>
        current.map((item) => (item.id === res.question.id ? res.question : item)),
      );
      notify(res.question.active ? 'Question turned on.' : 'Question turned off.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeQuestion(q: DnaQuestion) {
    setBusy('delete-' + q.id);
    setError('');
    try {
      await api('/dna-questions/' + q.id, { method: 'DELETE' });
      setQuestions((current) => current.filter((item) => item.id !== q.id));
      notify('Question deleted.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function applyOrder(nextIds: number[]) {
    setBusy('reorder');
    setError('');
    try {
      const res = await api<{ questions: DnaQuestion[] }>('/dna-questions/order', {
        method: 'PUT',
        body: json({ ids: nextIds }),
      });
      setQuestions(res.questions);
      syncDrafts(res.questions);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  function moveQuestion(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= questions.length) return;
    const ids = questions.map((q) => q.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void applyOrder(ids);
  }

  function handleDrop(targetId: number) {
    const fromId = draggingId;
    setDraggingId(null);
    setDragOverId(null);
    if (readOnly || !fromId || fromId === targetId) return;
    const ids = questions.map((q) => q.id);
    const fromIndex = ids.indexOf(fromId);
    const toIndex = ids.indexOf(targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    ids.splice(fromIndex, 1);
    ids.splice(toIndex, 0, fromId);
    void applyOrder(ids);
  }

  async function addQuestion(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newQuestion.trim();
    if (!trimmed) {
      setError('Enter a question.');
      return;
    }
    setBusy('create');
    setError('');
    try {
      const projectId = newProjectId ? Number(newProjectId) : null;
      const res = await api<{ question: DnaQuestion }>('/dna-questions', {
        method: 'POST',
        body: json({
          question: trimmed,
          guidance: newGuidance.trim(),
          project_id: projectId,
        }),
      });
      setQuestions((current) => [...current, res.question]);
      setDrafts((current) => ({
        ...current,
        [res.question.id]: {
          question: res.question.question,
          guidance: res.question.guidance,
          project_id: res.question.project_id,
        },
      }));
      setNewQuestion('');
      setNewGuidance('');
      setNewProjectId('');
      setAdding(false);
      notify('DNA question added.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="panel" aria-label="DNA questions">
      <div className="section-title">
        <h2>
          <HelpCircle size={20} />
          DNA questions
        </h2>
        {loaded && (
          <span className="muted dna-q-counter">
            {activeWorkspaceCount} of {limit} active (all projects)
          </span>
        )}
      </div>
      <p className="muted">
        Questions the DNA check answers for every company. Answers always quote where they came
        from.
      </p>
      <PageHelp id="settings:dna" role="admin" compact />
      {error && <Alert>{error}</Alert>}
      {loadError && (
        <ListLoadError
          what="DNA questions"
          error={loadError}
          onRetry={() => void load()}
        />
      )}
      {loading && !loaded ? (
        <Spinner text="Loading DNA questions…" />
      ) : !loaded ? null : (
        <>
          <div className="dna-q-list">
            {questions.map((q, index) => {
              const draft = drafts[q.id] ?? {
                question: q.question,
                guidance: q.guidance,
                project_id: q.project_id,
              };
              const dirty =
                draft.question.trim() !== q.question ||
                draft.guidance.trim() !== q.guidance ||
                (!q.built_in && draft.project_id !== q.project_id);
              const projectName =
                q.project_id !== null
                  ? projects.find((p) => p.id === q.project_id)?.name || `Project #${q.project_id}`
                  : 'All projects';
              const isDropTarget = dragOverId === q.id && draggingId !== q.id;
              return (
                <div
                  key={q.id}
                  className={
                    'dna-q-card' +
                    (q.active ? '' : ' is-inactive') +
                    (isDropTarget ? ' is-drag-over' : '')
                  }
                  draggable={!readOnly && !busy}
                  onDragStart={() => setDraggingId(q.id)}
                  onDragOver={(e) => {
                    if (readOnly || busy) return;
                    e.preventDefault();
                    setDragOverId(q.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverId === q.id) setDragOverId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDrop(q.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                >
                  <div className="dna-q-top">
                    <div className="dna-q-badges">
                      <span className="dna-q-grip" aria-hidden="true" title="Drag to reorder">
                        <GripVertical size={15} />
                      </span>
                      <span className="dna-q-pos">{index + 1}.</span>
                      {q.built_in ? (
                        <Badge value="ready">Built-in</Badge>
                      ) : q.project_id === null ? (
                        <Badge value="draft">{projectName}</Badge>
                      ) : (
                        <ProjectChip id={q.project_id} name={projectName} />
                      )}
                      {!q.active && <Badge value="blocked">Off</Badge>}
                    </div>
                    <div className="dna-q-order">
                      <button
                        type="button"
                        className="icon-button"
                        disabled={readOnly || !!busy || index === 0}
                        aria-label={'Move ' + q.question + ' up'}
                        title={readOnly ? readOnlyTip : 'Move up'}
                        onClick={() => moveQuestion(index, -1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        disabled={readOnly || !!busy || index === questions.length - 1}
                        aria-label={'Move ' + q.question + ' down'}
                        title={readOnly ? readOnlyTip : 'Move down'}
                        onClick={() => moveQuestion(index, 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                    </div>
                  </div>

                  <div className="dna-q-fields">
                    <label>
                      Question
                      <input
                        value={draft.question}
                        maxLength={DNA_MAX_QUESTION_LEN}
                        disabled={readOnly || !!busy}
                        onChange={(e) =>
                          setDrafts((current) => ({
                            ...current,
                            [q.id]: { ...draft, question: e.target.value },
                          }))
                        }
                      />
                    </label>
                    <label>
                      Guidance
                      <input
                        value={draft.guidance}
                        maxLength={DNA_MAX_GUIDANCE_LEN}
                        placeholder="What a good answer looks like"
                        disabled={readOnly || !!busy}
                        onChange={(e) =>
                          setDrafts((current) => ({
                            ...current,
                            [q.id]: { ...draft, guidance: e.target.value },
                          }))
                        }
                      />
                    </label>
                    <label className="dna-q-scope">
                      For
                      {q.built_in ? (
                        <input value="All projects" readOnly disabled />
                      ) : (
                        <select
                          value={draft.project_id === null ? '' : String(draft.project_id)}
                          disabled={readOnly || !!busy}
                          onChange={(e) =>
                            setDrafts((current) => ({
                              ...current,
                              [q.id]: {
                                ...draft,
                                project_id: e.target.value ? Number(e.target.value) : null,
                              },
                            }))
                          }
                        >
                          <option value="">All projects</option>
                          {projects.map((p) => (
                            <option key={p.id} value={String(p.id)}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                  </div>

                  <div className="dna-q-footer">
                    <div className="dna-q-footer-left">
                      <ActionWithTip id="settings.dna_question_save">
                        <button
                          type="button"
                          className="button secondary small"
                          disabled={readOnly || !!busy || !dirty}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => void saveQuestion(q)}
                        >
                          {busy === 'save-' + q.id ? <Spinner text="Saving…" /> : 'Save'}
                        </button>
                      </ActionWithTip>
                      <TipButton
                        tip="Control whether this question is used for research."
                        type="button"
                        className="text-button"
                        disabled={readOnly || !!busy}
                        title={readOnly ? readOnlyTip : undefined}
                        onClick={() => void toggleActive(q)}
                      >
                        {q.active ? 'Turn off' : 'Turn on'}
                      </TipButton>
                    </div>
                    {!q.built_in && (
                      <TipButton
                        tip="Remove this research question."
                        type="button"
                        className="text-button danger"
                        disabled={readOnly || !!busy}
                        title={readOnly ? readOnlyTip : 'Delete question'}
                        onClick={() => void removeQuestion(q)}
                      >
                        <Trash2 size={14} />
                        Delete
                      </TipButton>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {adding ? (
            <form className="dna-q-add-form" onSubmit={(e) => void addQuestion(e)}>
              <div className="dna-q-fields">
                <label>
                  Question
                  <input
                    value={newQuestion}
                    maxLength={DNA_MAX_QUESTION_LEN}
                    placeholder="e.g. Which ERP or CRM do they use?"
                    required
                    disabled={readOnly || !!busy}
                    onChange={(e) => setNewQuestion(e.target.value)}
                  />
                </label>
                <label>
                  Guidance
                  <input
                    value={newGuidance}
                    maxLength={DNA_MAX_GUIDANCE_LEN}
                    placeholder="What a good answer looks like"
                    disabled={readOnly || !!busy}
                    onChange={(e) => setNewGuidance(e.target.value)}
                  />
                </label>
                <label className="dna-q-scope">
                  For
                  <select
                    value={newProjectId}
                    disabled={readOnly || !!busy}
                    onChange={(e) => setNewProjectId(e.target.value)}
                  >
                    <option value="">All projects</option>
                    {projects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-actions">
                <ActionWithTip id="settings.dna_question_add">
                  <button
                    type="submit"
                    className="button primary small"
                    disabled={readOnly || !!busy || !newQuestion.trim()}
                    title={readOnly ? readOnlyTip : undefined}
                  >
                    <Plus size={14} />
                    Add question
                  </button>
                </ActionWithTip>
                <button
                  type="button"
                  className="button secondary small"
                  disabled={!!busy}
                  onClick={() => {
                    setAdding(false);
                    setNewQuestion('');
                    setNewGuidance('');
                    setNewProjectId('');
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="form-actions" style={{ marginTop: 14 }}>
              <ActionWithTip id="settings.dna_question_add">
                <button
                  type="button"
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setAdding(true)}
                >
                  <Plus size={15} />
                  Add a question
                </button>
              </ActionWithTip>
            </div>
          )}
        </>
      )}
    </section>
  );
}
