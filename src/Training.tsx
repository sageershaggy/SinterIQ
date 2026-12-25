import { InfoTip, TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Coach, CoachDocument } from './assistant/Coach';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Download,
  FileText,
  Globe,
  History,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
  CircleHelp,
} from 'lucide-react';
import type {
  Project,
  Source,
  Rubric,
  ServiceCategory,
  TrainingSnapshot,
  User,
} from '../shared/types';
import type { SourceDuplicate, SourceUpload, TrainingGraph } from '../shared/research';
import type { QualificationJobScope } from '../shared/qualification-jobs';
import type { TrainingImpact, TrainingVersionAddedRule } from '../shared/rule-suggestions';
import { formatUsd } from '../shared/ai-cost';
import { api, date, json } from './api';
import {
  DuplicateFlag,
  DuplicateSources,
  NotAddedAgain,
  ReadingNow,
} from './TrainingLibraryStatus';
import {
  ActionWithTip,
  Alert,
  Badge,
  DataTable,
  Empty,
  ExternalLink,
  GrowingTextarea,
  ListLoadError,
  Modal,
  PageHeader,
  Spinner,
} from './ui';
import {
  SourceStatus,
  TrainedNotice,
  TrainingDiff,
  TrainingGraphView,
  UploadProblems,
} from './TrainingInsight';
import { CriteriaTemplatePicker } from './CriteriaTemplates';
import { QualificationJob } from './QualificationJob';
import { useViewAs } from './ViewAs';
import { SuggestedRules } from './SuggestedRules';
import './WorkspaceLists.css';

interface Version {
  version: number;
  revision: number;
  created_at: string;
  created_by: string;
  added_rules?: TrainingVersionAddedRule[];
}
type Editor = {
  required: string[];
  summary: string;
  criteria: string;
  exclusions: string;
  questions: string;
  categories: string;
};
/** A service category as one editor line: "Name: what a good fit looks like". */
const categoryLine = (category: ServiceCategory) =>
  category.description ? category.name + ': ' + category.description : category.name;
const edit = (rubric: Rubric): Editor => ({
  required: rubric.required_criteria ?? [],
  summary: rubric.summary,
  criteria: rubric.criteria.join('\n'),
  exclusions: rubric.exclusions.join('\n'),
  questions: rubric.questions.join('\n'),
  categories: (rubric.categories ?? []).map(categoryLine).join('\n'),
});
const lines = (value: string) =>
  value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
/** The editor's category lines back as categories: the name is everything before the first colon. */
const categoryList = (value: string): ServiceCategory[] =>
  lines(value).map((line) => {
    const colon = line.indexOf(':');
    return colon < 0
      ? { name: line, description: '' }
      : { name: line.slice(0, colon).trim(), description: line.slice(colon + 1).trim() };
  });
const domain = (value: string) => {
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
export default function Training({
  project,
  user,
  onChange,
  onEditProject,
  notify,
}: {
  project: Project;
  user: User;
  onChange: () => void;
  onEditProject: () => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const isManager = user.role === 'admin';
  const canPublish = isManager || user.role === 'researcher';
  const canEditRules = canPublish && !readOnly;
  const nextVersion = (project.active_version || 0) + 1;
  const base = '/projects/' + project.id;
  const [rawSources, setSources] = useState<Source[]>([]),
    [rawVersions, setVersions] = useState<Version[]>([]),
    [loadedProject, setLoadedProject] = useState<number | null>(null),
    [loading, setLoading] = useState(true);
  const loaded = loadedProject === project.id;
  const sources = loaded ? rawSources : [];
  const versions = loaded ? rawVersions : [];
  const [editor, setEditor] = useState<Editor>(edit(project.rubric)),
    [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState(''),
    [uploadsError, setUploadsError] = useState(''),
    [graphError, setGraphError] = useState(''),
    [retryKey, setRetryKey] = useState(0),
    [mode, setMode] = useState<'note' | 'website' | 'template' | null>(null);
  const [preview, setPreview] = useState<Source | null>(null),
    [remove, setRemove] = useState<Source | null>(null);
  const [oldVersion, setOldVersion] = useState<{
    version: number;
    snapshot: TrainingSnapshot;
    added_rules?: TrainingVersionAddedRule[];
  } | null>(null);
  const [publishOpen, setPublishOpen] = useState(false),
    [impactLoading, setImpactLoading] = useState(false),
    [impact, setImpact] = useState<TrainingImpact | null>(null),
    [impactError, setImpactError] = useState(''),
    [justPublished, setJustPublished] = useState<{ version: number; count: number } | null>(null),
    [requalifyScope, setRequalifyScope] = useState<QualificationJobScope | null>(null);
  const [rawAnalyses, setAnalyses] = useState<
    Array<{ id: number; rubric: Rubric; revision: number; created_at: string }>
  >([]);
  const analyses = loaded ? rawAnalyses : [];
  const fileRef = useRef<HTMLInputElement>(null);
  // What happened to each upload, how the published rules played out, and the published
  // version itself, for showing what a draft changes. None of these blocks the page.
  const [rawUploads, setUploads] = useState<SourceUpload[]>([]),
    [uploadsProject, setUploadsProject] = useState<number | null>(null),
    [uploadsKey, setUploadsKey] = useState(0),
    [rawGraph, setGraph] = useState<TrainingGraph | null>(null),
    [graphProject, setGraphProject] = useState<number | null>(null),
    [rawPublished, setPublished] = useState<TrainingSnapshot | null>(null),
    [publishedScope, setPublishedScope] = useState(''),
    [trained, setTrained] = useState(false);
  const uploads = uploadsProject === project.id ? rawUploads : [];
  const graph = graphProject === project.id ? rawGraph : null;
  const currentPublishedScope = `${project.id}:${project.active_version}`;
  const published =
    project.active_version && publishedScope === currentPublishedScope ? rawPublished : null;
  const graphRef = useRef<HTMLElement>(null);
  // Sources that repeat another, for the flag on each row and "Remove duplicates".
  const [rawDuplicates, setDuplicates] = useState<SourceDuplicate[]>([]);
  const [duplicatesProject, setDuplicatesProject] = useState<number | null>(null);
  const duplicates = duplicatesProject === project.id ? rawDuplicates : [];
  const prevProjectId = useRef(project.id);
  useEffect(() => {
    if (prevProjectId.current !== project.id) {
      prevProjectId.current = project.id;
      readingBefore.current = 0;
      setError('');
      setLoadError('');
      setUploadsError('');
    }
  }, [project.id]);
  useEffect(() => {
    const controller = new AbortController();
    let retryTimer: number | undefined;
    api<SourceUpload[]>(base + '/training/uploads', { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          setUploads(data);
          setUploadsProject(project.id);
          setUploadsError('');
        }
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setUploadsError(e.message);
        if (readingBefore.current > 0) {
          retryTimer = window.setTimeout(() => setUploadsKey((n) => n + 1), 3000);
        }
      });
    return () => {
      controller.abort();
      window.clearTimeout(retryTimer);
    };
  }, [project.id, project.revision, uploadsKey, retryKey]);
  useEffect(() => {
    let cancelled = false;
    api<SourceDuplicate[]>(base + '/training/duplicates')
      .then((data) => {
        if (!cancelled) {
          setDuplicates(data);
          setDuplicatesProject(project.id);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDuplicates([]);
          setDuplicatesProject(project.id);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.revision, retryKey]);
  // While a document is being read — here or in another tab — check again every few seconds,
  // and reload the library when a read has finished, so it shows up only once it really is read.
  const readingNow = uploads.filter((item) => item.status === 'READING').length;
  const readingBefore = useRef(0);
  useEffect(() => {
    if (readingNow < readingBefore.current) onChange();
    readingBefore.current = readingNow;
    if (!readingNow) return;
    const timer = window.setTimeout(() => setUploadsKey((n) => n + 1), 3000);
    return () => window.clearTimeout(timer);
  }, [readingNow, uploads]);
  useEffect(() => {
    let cancelled = false;
    const pubScope = `${project.id}:${project.active_version}`;
    setGraphError('');
    api<TrainingGraph>(base + '/training/graph')
      .then((data) => {
        if (!cancelled) {
          setGraph(data);
          setGraphProject(project.id);
        }
      })
      .catch((e) => !cancelled && setGraphError(e.message));
    if (project.active_version)
      api<{ snapshot: TrainingSnapshot }>(base + '/training/versions/' + project.active_version)
        .then((data) => {
          if (!cancelled) {
            setPublished(data.snapshot);
            setPublishedScope(pubScope);
          }
        })
        .catch((e) => !cancelled && setGraphError(e.message));
    else {
      setPublished(null);
      setPublishedScope('');
    }
    return () => {
      cancelled = true;
    };
  }, [project.id, project.active_version, retryKey]);
  // The rules in the editor belong to this state of the project. Loading the same state again, or
  // failing to load a new one, must not replace rules someone is typing.
  const rulesScope = `${project.id}:${project.revision}:${project.active_version}`;
  const editorScope = useRef(rulesScope);
  function startRules() {
    if (editorScope.current === rulesScope) return;
    editorScope.current = rulesScope;
    setEditor(edit(project.rubric));
    setDirty(false);
  }
  useEffect(startRules, [project.id]);
  const publishedHashes = published ? new Set(published.sources.map((s) => s.sha256)) : null;
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    Promise.all([
      api<{ sources: Source[]; versions: Version[] }>(base),
      api<typeof rawAnalyses>(base + '/training/analyses'),
    ])
      .then(([data, history]) => {
        if (!cancelled) {
          setSources(data.sources);
          setVersions(data.versions);
          setAnalyses(history);
          setLoadedProject(project.id);
          startRules();
        }
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.revision, project.active_version, retryKey]);
  async function perform(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function update(key: keyof Editor, value: string) {
    setEditor((current) => ({ ...current, [key]: value }));
    setDirty(true);
  }
  async function saveRubric(next: Editor, message: string) {
    await perform('save', async () => {
      await api(base + '/training/rubric', {
        method: 'PUT',
        body: json({
          revision: project.revision,
          rubric: {
            summary: next.summary,
            criteria: lines(next.criteria),
            required_criteria: next.required.filter(c => lines(next.criteria).includes(c)),
            exclusions: lines(next.exclusions),
            questions: lines(next.questions),
            categories: categoryList(next.categories),
          },
        }),
      });
      onChange();
      setDirty(false);
      setTrained(false);
      notify(message);
    });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    await saveRubric(editor, 'Draft rules saved. Publish them when they are ready.');
  }
  /**
   * Open questions block publishing on purpose, but a migrated project starts with a seeded
   * question, so the gate has to be resolvable from where it is reported. Clearing saves the
   * draft too, because an unsaved draft is itself a second gate.
   */
  async function resolveQuestions() {
    const next = { ...editor, questions: '' };
    setEditor(next);
    await saveRubric(next, 'Open questions cleared. You can publish this training version now.');
  }
  /**
   * Train AI: reads every source (and outstanding lead feedback) and drafts updated rules. The
   * draft lands in the editor with its changes against the published version and the graph;
   * nothing is used for qualification until someone saves and publishes it.
   */
  async function analyze() {
    await perform('analyze', async () => {
      const result = await api<{ rubric: Rubric; revision: number }>(base + '/training/analyze', {
        method: 'POST',
        body: json({ revision: project.revision }),
      });
      setEditor({ ...edit(result.rubric), required: editor.required });
      setDirty(true);
      setTrained(true);
      // The graph is how the draft is reviewed: which sources ground which rules.
      setTimeout(
        () => graphRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        80,
      );
      notify('Train AI drafted updated rules. Review the changes, then save and publish.');
    });
  }
  useEffect(() => {
    setPublishOpen(false);
    setImpact(null);
    setImpactError('');
    setJustPublished(null);
    setRequalifyScope(null);
  }, [project.id]);
  useEffect(() => {
    if (project.revision !== project.trained_revision) setJustPublished(null);
  }, [project.revision, project.trained_revision]);

  async function openPublishDialog() {
    setPublishOpen(true);
    if (!isManager) return;
    setImpactLoading(true);
    setImpact(null);
    setImpactError('');
    try {
      const data = await api<TrainingImpact>(base + '/training/impact');
      setImpact(data);
    } catch (e) {
      setImpactError((e as Error).message);
    } finally {
      setImpactLoading(false);
    }
  }
  async function publish() {
    await perform('publish', async () => {
      const publishedProject = await api<Project>(base + '/training/publish', {
        method: 'POST',
        body: json({ revision: project.revision }),
      });
      const totalToRequalify =
        (impact?.will_become_out_of_date ?? 0) + (impact?.already_out_of_date ?? 0);
      const liveVersion = publishedProject.active_version ?? nextVersion;
      setPublishOpen(false);
      onChange();
      if (totalToRequalify > 0) {
        setJustPublished({ version: liveVersion, count: totalToRequalify });
      }
      notify('Version ' + liveVersion + ' is live.');
    });
  }
  const ready = project.trained_revision === project.revision;
  // The live version and the two before it answer almost every "what changed?" question.
  const versionPreview = 3;
  const [allVersions, setAllVersions] = useState(false);
  const shownVersions = allVersions ? versions : versions.slice(0, versionPreview);
  const checklist = [
    {
      done: sources.some((s) => s.kind === 'document' || s.kind === 'note'),
      text: 'Training document or research notes',
    },
    {
      done:
        Boolean(project.website) &&
        sources.some((s) => s.kind === 'website' && domain(s.url) === domain(project.website)),
      text: 'Business website and captured context',
    },
    {
      done:
        Boolean(editor.summary.trim()) &&
        lines(editor.criteria).length > 0 &&
        lines(editor.questions).length === 0,
      text: 'Qualification rules with open questions resolved',
    },
  ];
  /**
   * Publishing is gated, so say which gate is closed. A disabled button with generic
   * copy next to it reads as broken.
   */
  const openQuestions = lines(editor.questions).length;
  const blocker = !project.website
    ? 'Add the business website in Project settings first.'
    : !checklist[0].done
      ? 'Attach a training document or write research notes first.'
      : !checklist[1].done
        ? 'Capture the business website as a source — it must match the domain in Project settings.'
        : !editor.summary.trim()
          ? 'Write the business context and ideal customer above.'
          : lines(editor.criteria).length === 0
            ? 'Add at least one positive qualification criterion.'
            : openQuestions > 0
              ? 'Answer the ' +
                openQuestions +
                ' open question' +
                (openQuestions === 1 ? '' : 's') +
                ' above with your client, then clear ' +
                (openQuestions === 1 ? 'it' : 'them') +
                ' below. Publishing is blocked while any remain.'
              : '';
  return (
    <>
      <PageHeader
        icon={<BookOpen size={20} />}
        object={project.name}
        title="Training"
        helpId="training"
        helpRole={user.role}
        meta={
          <Badge value={ready ? 'ready' : 'draft'}>
            {ready
              ? 'Published · v' + project.active_version
              : 'Draft · revision ' + project.revision}
          </Badge>
        }
        actions={
          canPublish && (
            <>
              {isManager && ready && !dirty && (
                <span className="muted training-draft-hint">
                  Approve a suggestion to draft version {nextVersion}
                </span>
              )}
              <ActionWithTip id="training.publish">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || !!busy || dirty || ready || !checklist.every((c) => c.done)}
                  title={
                    readOnly
                      ? readOnlyTip
                      : dirty
                        ? 'Save your draft before publishing.'
                        : blocker || undefined
                  }
                  onClick={() => void openPublishDialog()}
                >
                  <CheckCircle2 size={16} />
                  Publish version {nextVersion}
                </button>
              </ActionWithTip>
            </>
          )
        }
      />
      {error && <Alert>{error}</Alert>}
      {(loadError || uploadsError || graphError) && (
        <ListLoadError
          what="training"
          error={loadError || uploadsError || graphError}
          onRetry={() => {
            setLoadError('');
            setUploadsError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {justPublished && isManager && ready && (
        <div className="inline-notice training-requalify-prompt" role="status">
          <CheckCircle2 size={18} />
          <span>
            <strong>
              Version {justPublished.version} is live. Requalify{' '}
              {justPublished.count.toLocaleString()}{' '}
              {justPublished.count === 1 ? 'result' : 'results'} now?
            </strong>
          </span>
          <div className="training-requalify-actions">
            <ActionWithTip id="training.requalify">
              <button
                type="button"
                className="button primary"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => {
                  setRequalifyScope('stale');
                  setJustPublished(null);
                }}
              >
                Requalify now
              </button>
            </ActionWithTip>
            <button
              type="button"
              className="button secondary"
              onClick={() => setJustPublished(null)}
            >
              Not now
            </button>
          </div>
        </div>
      )}
      {!ready && (
        <div className="training-status">
          <div className="training-status-icon">
            <BookOpen size={23} />
          </div>
          <div>
            <strong>
              {ready
                ? 'Your project training is ready.'
                : project.active_version
                  ? 'Your training has changed.'
                  : 'Build and approve your training.'}
            </strong>
            <p>
              {ready
                ? 'Each analysis uses this approved version and retains its original source context.'
                : project.active_version
                  ? 'Publish a new version to qualify with your latest context. Existing results are flagged for requalification.'
                  : 'Add sources, review the rules, then publish. You stay in control of what qualifies a lead.'}
            </p>
          </div>
        </div>
      )}
      <div className="training-layout">
        <div>
          <section className="panel">
            <div className="section-title">
              <h2>
                Source library {loaded && <span>{sources.length}</span>}
              </h2>
              <span className="muted">Project knowledge</span>
            </div>
            <div className="source-actions">
              <ActionWithTip id="training.upload_doc">
                <button
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={16} />
                  Upload document
                </button>
              </ActionWithTip>
              <ActionWithTip id="training.add_website">
                <button
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setMode('website')}
                >
                  <Globe size={16} />
                  Add website
                </button>
              </ActionWithTip>
              <ActionWithTip id="training.add_note">
                <button
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setMode('note')}
                >
                  <Plus size={16} />
                  Write notes
                </button>
              </ActionWithTip>
              <ActionWithTip id="training.use_template">
                <button
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setMode('template')}
                >
                  <ClipboardList size={16} />
                  Add criteria document
                </button>
              </ActionWithTip>
              <input
                ref={fileRef}
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                className="visually-hidden"
                type="file"
                aria-label="Upload training document"
                accept=".pdf,.docx,.xlsx,.csv,.tsv,.md,.txt"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file && file.size > 5_000_000) {
                    setError(
                      file.name +
                        ' was not uploaded: it is larger than 5 MB. Split it or export the text, then upload it again.',
                    );
                    return;
                  }
                  if (file)
                    void perform('upload', async () => {
                      const data = new FormData();
                      data.set('file', file);
                      data.set('revision', String(project.revision));
                      try {
                        const source = await api<Source>(base + '/sources/upload', {
                          method: 'POST',
                          body: data,
                        });
                        onChange();
                        notify(
                          source.title +
                            ' uploaded and read: ' +
                            source.content.length.toLocaleString() +
                            ' characters.',
                        );
                      } finally {
                        // A refused upload is logged too, so the library can say why.
                        setUploadsKey((n) => n + 1);
                      }
                    });
                }}
              />
            </div>
            <p className="fine-print source-hint">
              PDF, DOCX, Excel, CSV, TSV, Markdown or text · up to 5 MB per document · text-based
              PDFs
            </p>
            {busy === 'upload' && <Spinner text="Reading your document…" />}
            {busy !== 'upload' && <ReadingNow uploads={uploads} />}
            <DuplicateSources
              duplicates={duplicates}
              busy={readOnly || !!busy}
              onRemove={async (ids) => {
                await api(base + '/training/duplicates/remove', {
                  method: 'POST',
                  body: json({ revision: project.revision, ids }),
                });
                onChange();
                notify(
                  (ids.length === 1 ? 'One duplicate source' : ids.length + ' duplicate sources') +
                    ' removed. The oldest copy of each is kept.',
                );
              }}
            />
            {loading && !loaded ? (
              <Spinner text="Loading source library…" />
            ) : sources.length ? (
              <DataTable
                label="Source library"
                className="workspace-list training-sources"
                head={
                  <>
                    <th>Source</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </>
                }
              >
                {sources.map((source) => (
                  <tr key={source.id}>
                    <td data-label="Source">
                      <div className="training-source">
                        <span className={'source-icon ' + source.kind}>
                          {source.kind === 'website' ? <Globe size={21} /> : <FileText size={21} />}
                        </span>
                        <div>
                          <TipButton tip="Inspect this training source." className="source-title" onClick={() => setPreview(source)}>
                            {source.title}
                          </TipButton>
                          <small>
                            {source.kind === 'website'
                              ? 'Website snapshot'
                              : source.kind === 'document'
                                ? 'Training document'
                                : 'Research notes'}
                          </small>
                          {isManager && !readOnly && source.kind === 'document' && (
                            <CoachDocument id={source.id} disabled={dirty || !!busy} />
                          )}
                        </div>
                      </div>
                    </td>
                    <td data-label="Status">
                      <div>
                        <SourceStatus
                          source={source}
                          upload={uploads.find(
                            (item) => item.source_id === source.id && item.status === 'READ',
                          )}
                          publishedHashes={publishedHashes}
                          activeVersion={project.active_version}
                        />
                        <DuplicateFlag
                          duplicate={duplicates.find((item) => item.id === source.id)}
                        />
                        <span className="source-date">Added {date(source.created_at)}</span>
                      </div>
                    </td>
                    <td data-label="Actions">
                      <ActionWithTip id="training.delete_source">
                        <button
                          className="icon-button"
                          title={readOnly ? readOnlyTip : 'Remove source'}
                          aria-label={'Remove ' + source.title}
                          disabled={readOnly || !!busy}
                          onClick={() => setRemove(source)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </ActionWithTip>
                    </td>
                  </tr>
                ))}
              </DataTable>
            ) : !loaded ? null : (
              <Empty icon={<FileText size={26} />} title="No training sources yet">
                Upload your ideal customer profile, product guide, qualification handbook or a
                research brief.
              </Empty>
            )}
            <UploadProblems uploads={uploads} sources={sources} />
            <NotAddedAgain uploads={uploads} />
            <div className="source-library-footer">
              <Globe size={15} />
              <ExternalLink url={project.website} />
              {!readOnly && (
                <TipButton tip="Change the project background used for training." className="text-button" onClick={onEditProject}>
                  Edit project context
                </TipButton>
              )}
            </div>
          </section>
          {!ready && (
            <section className="panel training-checklist">
              <div className="section-title">
                <h2>Publishing checklist</h2>
                <ShieldCheckIcon />
              </div>
              {checklist.map((item) => (
                <div className={'checklist-row ' + (item.done ? 'complete' : '')} key={item.text}>
                  {item.done ? <CheckCircle2 size={18} /> : <span className="empty-check" />}
                  <span>{item.text}</span>
                </div>
              ))}
              <p className="fine-print">
                Publishing saves a version of your sources and rules. Future changes will require a
                new version.
              </p>
            </section>
          )}
          <section className="panel versions">
            <div className="section-title">
              <h2>Training versions</h2>
              <History size={18} />
            </div>
            {loading && !loaded ? (
              <Spinner text="Loading versions…" />
            ) : versions.length ? (
              shownVersions.map((version) => (
                <div key={version.version} className="version-entry">
                  <TipButton
                    tip="Inspect this published version of the training rules."
                    className="version-row"
                    onClick={() =>
                      void perform('version', async () =>
                        setOldVersion(await api(base + '/training/versions/' + version.version)),
                      )
                    }
                  >
                    <span className="version-number">v{version.version}</span>
                    <span>
                      <strong>
                        {version.version === project.active_version
                          ? 'Latest published version'
                          : 'Previous version'}
                      </strong>
                      <small>
                        {date(version.created_at)} · {version.created_by}
                      </small>
                      {!!version.added_rules?.length && (
                        <small className="version-added-summary">
                          Version {version.version} added {version.added_rules.length}{' '}
                          {version.added_rules.length === 1 ? 'rule' : 'rules'} from suggestions
                        </small>
                      )}
                    </span>
                    <ArrowRight size={16} />
                  </TipButton>
                  {!!version.added_rules?.length && (
                    <ul className="version-added-rules">
                      {version.added_rules.map((rule) => (
                        <li key={rule.suggestion_id}>
                          <span className="version-rule-kind">
                            {rule.kind === 'EXCLUSION' ? 'Exclusion' : 'Criterion'}
                          </span>
                          <span>{rule.rule_text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            ) : !loaded ? null : (
              <p className="muted">Your first published version will appear here.</p>
            )}
            {versions.length > versionPreview && (
              <TipButton
                tip="Expand or collapse the training version list."
                type="button"
                className="text-button versions-toggle"
                onClick={() => setAllVersions((current) => !current)}
              >
                {allVersions
                  ? 'Show fewer versions'
                  : 'Show ' +
                    (versions.length - versionPreview) +
                    ' earlier version' +
                    (versions.length - versionPreview === 1 ? '' : 's')}
              </TipButton>
            )}
            {analyses.length > 0 && (
              <details>
                <summary>Previous training analyses ({analyses.length})</summary>
                {analyses.map((item) => (
                  <TipButton
                    tip="Load this proposal into the rules editor for review."
                    className="analysis-history"
                    key={item.id}
                    title={readOnly ? readOnlyTip : undefined}
                    disabled={!canEditRules || !!busy}
                    onClick={() => {
                      setEditor({ ...edit(item.rubric), required: editor.required });
                      setDirty(true);
                      notify(
                        'Previous proposal loaded into the editor. Review it against the current sources.',
                      );
                    }}
                  >
                    {date(item.created_at)} · source revision {item.revision}
                    <ArrowRight size={14} />
                  </TipButton>
                ))}
              </details>
            )}
          </section>
        </div>
        <section className="panel rubric-panel">
          <div className="section-title">
            <div>
              <h2>Project training rules</h2>
            </div>
            <Sparkles size={21} />
          </div>
          <p className="muted">
            Train AI reads every source and drafts updated rules, or write them yourself. Nothing is
            used for qualification until you approve and publish it.
          </p>
          {project.pending_feedback_count > 0 && (
            <div className="inline-notice">
              <Sparkles size={20} />
              <span>
                <strong>
                  {project.pending_feedback_count} lead correction
                  {project.pending_feedback_count === 1 ? '' : 's'} waiting.
                </strong>{' '}
                Train AI rewrites the criteria and exclusions around this feedback. Publishing
                applies it to future research.
              </span>
            </div>
          )}
          <ActionWithTip id="training.train_ai">
            <button
              className="button analyze-button train-ai-button"
              disabled={readOnly || !!busy || !sources.length}
              onClick={analyze}
              title={
                readOnly
                  ? readOnlyTip
                  : 'Reads every source and drafts updated rules. Publishing stays your decision.'
              }
            >
              {busy === 'analyze' ? (
                <Spinner text="Training on your sources…" />
              ) : (
                <>
                  <Sparkles size={17} />
                  Train AI
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </ActionWithTip>
          {trained && dirty && <TrainedNotice version={project.active_version} />}
          {published && project.active_version && (
            <TrainingDiff
              published={published.rubric}
              version={project.active_version}
              draft={{
                summary: editor.summary,
                criteria: lines(editor.criteria),
                exclusions: lines(editor.exclusions),
                categories: categoryList(editor.categories).map(categoryLine),
              }}
            />
          )}
          <TipButton
            tip="Explore the training information as a graph."
            type="button"
            className="text-button graph-link"
            onClick={() => graphRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            See the graph view
          </TipButton>
          {!readOnly && <Coach project={project} manager={isManager} disabled={dirty || !!busy} />}
          <form onSubmit={save} className="form-stack">
            <label>
              Business context & ideal customer
              <GrowingTextarea
                rows={5}
                value={editor.summary}
                onChange={(e) => update('summary', e.target.value)}
                placeholder="What is this project looking for, and why?"
                maxLength={6000}
                readOnly={!canEditRules}
                required
              />
            </label>
            <label>
              Positive qualification criteria
              <small>
                One criterion per line. Each criterion contributes equally to the fit score.
              </small>
              <GrowingTextarea
                rows={7}
                value={editor.criteria}
                onChange={(e) => update('criteria', e.target.value)}
                placeholder="Has an in-house engineering team…"
                readOnly={!canEditRules}
                required
              />
            </label>
            {lines(editor.criteria).length > 0 && (
              <fieldset>
                <legend>Required criteria <InfoTip id="training.required" /></legend>
                {[...new Set(lines(editor.criteria))].map(rule => (
                  <label key={rule} className="check">
                    <input type="checkbox" disabled={!isManager || !canEditRules}
                      checked={editor.required.includes(rule)}
                      onChange={event => {
                        const required = event.target.checked
                          ? [...editor.required, rule] : editor.required.filter(c => c !== rule);
                        setEditor({ ...editor, required });
                        setDirty(true);
                      }} />
                    {rule}
                  </label>
                ))}
              </fieldset>
            )}
            <label>
              Exclusion rules
              <small>One exclusion per line. A supported exclusion can disqualify a lead.</small>
              <GrowingTextarea
                rows={6}
                value={editor.exclusions}
                onChange={(e) => update('exclusions', e.target.value)}
                placeholder="Direct competitor manufacturing the same product…"
                readOnly={!canEditRules}
              />
            </label>
            <label>
              Service categories
              <small>
                One per line as Name: what a good fit looks like. Each lead is rated a good,
                possible or no fit for every category, beside its fit score.
              </small>
              <GrowingTextarea
                rows={4}
                value={editor.categories}
                onChange={(e) => update('categories', e.target.value)}
                placeholder="Website development: an outdated or missing website, or a site that cannot take online orders…"
                readOnly={!canEditRules}
              />
            </label>
            <label>
              Open questions
              <small>Resolve these questions, then remove them before publishing.</small>
              <GrowingTextarea
                rows={3}
                value={editor.questions}
                onChange={(e) => update('questions', e.target.value)}
                placeholder="No open questions"
                readOnly={!canEditRules}
              />
            </label>
            <div className="rubric-footer">
              <span className="fine-print">
                {!canPublish
                  ? 'Managers and BDAs can edit and publish training rules.'
                  : dirty
                    ? 'You have unsaved draft changes.'
                    : 'Draft saved.'}
              </span>
              {canPublish && (
                <ActionWithTip id="training.save_draft">
                  <button
                    className="button secondary"
                    disabled={readOnly || !!busy || !dirty}
                    title={readOnly ? readOnlyTip : undefined}
                  >
                    {busy === 'save' ? (
                      <Spinner />
                    ) : (
                      <>
                        <Save size={15} />
                        Save draft
                      </>
                    )}
                  </button>
                </ActionWithTip>
              )}
            </div>
          </form>
          {ready && !dirty ? (
            <div className="publish-box is-live">
              <CheckCircle2 size={20} />
              <div>
                <strong>Training v{project.active_version} is live</strong>
                <p>
                  Every qualification runs against this version.
                  {canPublish
                    ? ' Edit the rules and save to prepare the next one.'
                    : ' Managers and BDAs can edit and publish training rules.'}
                </p>
                {/* Leads judged on an earlier version, and the job that brings them onto this one. */}
                <QualificationJob
                  project={project}
                  notify={notify}
                  variant="training"
                  openScope={requalifyScope}
                  onOpenScopeHandled={() => setRequalifyScope(null)}
                />
              </div>
            </div>
          ) : (
            <div className="publish-box">
              <div>
                <strong>{ready ? 'Unsaved changes' : 'Approve this training version'}</strong>
                <p>
                  {!canPublish
                    ? 'Managers and BDAs can edit and publish training rules.'
                    : ready
                      ? 'Save your changes to start a new version, then review and publish it.'
                      : dirty
                        ? 'Save your draft before publishing.'
                        : blocker ||
                          'Confirm that the sources and rules reflect how this project should qualify leads.'}
                </p>
              </div>
              {canPublish && !ready && openQuestions > 0 && (
                <ActionWithTip id="training.resolve_questions">
                  <button
                    className="button secondary"
                    type="button"
                    disabled={readOnly || !!busy}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={resolveQuestions}
                  >
                    {busy === 'save' ? (
                      <Spinner />
                    ) : (
                      <>
                        <CheckCircle2 size={15} />
                        Mark resolved &amp; clear
                      </>
                    )}
                  </button>
                </ActionWithTip>
              )}
              {canPublish && (
                <ActionWithTip id="training.publish">
                  <button
                    type="button"
                    className="button primary"
                    disabled={readOnly || !!busy || dirty || ready || !checklist.every((c) => c.done)}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => void openPublishDialog()}
                  >
                    {busy === 'publish' ? (
                      <Spinner />
                    ) : (
                      <>
                        <CheckCircle2 size={16} />
                        Publish version {nextVersion}
                      </>
                    )}
                  </button>
                </ActionWithTip>
              )}
            </div>
          )}
        </section>
      </div>
      <SuggestedRules
        projectId={project.id}
        projectRevision={project.revision}
        user={user}
        onApproved={onChange}
        notify={notify}
      />
      <section className="panel training-graph-panel" ref={graphRef} aria-labelledby="graph-title">
        <div className="section-title">
          <div>
            <h2 id="graph-title">How the training connects</h2>
          </div>
        </div>
        <p className="muted">
          {dirty
            ? 'Your sources, the draft rules in the editor, and how the leads qualified on the published version came out on each rule.'
            : 'Your sources, the rules, and how the leads qualified on the published version came out on each rule.'}
        </p>
        {loaded && graph ? (
          <TrainingGraphView
            sources={sources}
            graph={graph}
            draft={{
              summary: editor.summary,
              criteria: lines(editor.criteria),
              exclusions: lines(editor.exclusions),
            }}
          />
        ) : (
          !loadError && !graphError && <Spinner text="Loading the graph…" />
        )}
      </section>
      {mode === 'template' && (
        <CriteriaTemplatePicker
          busy={!!busy}
          error={error}
          onClose={() => setMode(null)}
          onAdd={(template) =>
            void perform('template', async () => {
              try {
                const source = await api<Source>(base + '/sources/template', {
                  method: 'POST',
                  body: json({ template, revision: project.revision }),
                });
                setMode(null);
                onChange();
                notify(
                  source.title +
                    ' added to the source library. Run Train AI to turn it into draft rules.',
                );
              } finally {
                setUploadsKey((n) => n + 1);
              }
            })
          }
        />
      )}
      {(mode === 'note' || mode === 'website') && (
        <SourceForm
          mode={mode}
          website={project.website}
          busy={!!busy}
          requestError={error}
          onClose={() => setMode(null)}
          onSubmit={(data) =>
            perform(mode, async () => {
              const result = await api<{ truncated?: boolean }>(
                base + '/sources' + (mode === 'website' ? '/website' : ''),
                {
                  method: 'POST',
                  body: json({ ...data, revision: project.revision }),
                },
              );
              setMode(null);
              onChange();
              notify(
                result.truncated
                  ? 'Website excerpt saved (first 30,000 characters).'
                  : 'Source added to the project library.',
              );
            })
          }
        />
      )}
      {preview && (
        <Modal title={preview.title} onClose={() => setPreview(null)} wide>
          <div className="source-preview">
            <div className="preview-meta">
              <Badge value="ready">Source text</Badge>
              {preview.url && <ExternalLink url={preview.url} />}
              <a
                className="button secondary"
                href={'/api' + base + '/sources/' + preview.id + '/download'}
              >
                <Download size={15} />
                Download
              </a>
            </div>
            <pre>{preview.content}</pre>
            <small className="fine-print">
              Captured {date(preview.created_at)} · Content fingerprint{' '}
              {preview.sha256.slice(0, 16)}
            </small>
          </div>
        </Modal>
      )}
      {remove && (
        <Modal title="Remove this source?" onClose={() => setRemove(null)}>
          <div className="form-stack">
            <p>
              Remove <strong>{remove.title}</strong> from the current library? Published versions
              keep their original source text. This changes the training draft.
            </p>
            <div className="form-actions">
              <button className="button secondary" onClick={() => setRemove(null)}>
                Keep source
              </button>
              <ActionWithTip id="training.delete_source">
                <button
                  className="button danger"
                  disabled={!!busy}
                  onClick={() =>
                    void perform('remove', async () => {
                      await api(base + '/sources/' + remove.id, {
                        method: 'DELETE',
                        body: json({ revision: project.revision }),
                      });
                      setRemove(null);
                      onChange();
                      notify('Source removed from the draft library.');
                    })
                  }
                >
                  Remove source
                </button>
              </ActionWithTip>
            </div>
          </div>
        </Modal>
      )}
      {publishOpen && (
        <Modal
          title={'Publish version ' + nextVersion}
          onClose={() => busy !== 'publish' && setPublishOpen(false)}
        >
          <div className="form-stack">
            <p>
              With AI configured, publishing services creates reusable search templates in one paid
              AI call for this version.
            </p>
            {!isManager ? (
              <p>
                Publish these rules for future checks? Existing results will need requalification.
              </p>
            ) : impactLoading ? (
              <Spinner text="Checking impact…" />
            ) : impactError ? (
              <Alert>{impactError}</Alert>
            ) : impact ? (
              <p className="publish-impact-copy">
                {impact.will_become_out_of_date > 0 ? (
                  <>
                    Publishing makes{' '}
                    <strong>{impact.will_become_out_of_date.toLocaleString()}</strong>{' '}
                    {impact.will_become_out_of_date === 1 ? 'result' : 'results'} out of date.
                    {impact.already_out_of_date > 0 && (
                      <>
                        {' '}
                        {impact.already_out_of_date.toLocaleString()} more{' '}
                        {impact.already_out_of_date === 1 ? 'is' : 'are'} already out of date.
                      </>
                    )}
                  </>
                ) : impact.already_out_of_date > 0 ? (
                  <>
                    <strong>{impact.already_out_of_date.toLocaleString()}</strong>{' '}
                    {impact.already_out_of_date === 1 ? 'result is' : 'results are'} already out of
                    date.
                  </>
                ) : (
                  <>No existing results will become out of date.</>
                )}
                {impact.past_qualified > 0 && (
                  <>
                    {' '}
                    <strong>{impact.past_qualified.toLocaleString()}</strong>{' '}
                    {impact.past_qualified === 1 ? 'company is' : 'companies are'} already past
                    Qualified and {impact.past_qualified === 1 ? 'stays' : 'stay'} where{' '}
                    {impact.past_qualified === 1 ? 'it is' : 'they are'}.
                  </>
                )}
                {impact.rules_added.criteria > 0 && impact.criteria_before > 0 ? (
                  <>
                    {' '}
                    Adding {impact.rules_added.criteria}{' '}
                    {impact.rules_added.criteria === 1 ? 'criterion' : 'criteria'} changes every
                    score (it is criteria met out of {impact.criteria_after}, not out of{' '}
                    {impact.criteria_before}).
                  </>
                ) : impact.criteria_before > 0 &&
                  impact.criteria_after !== impact.criteria_before ? (
                  <>
                    {' '}
                    Changing the criteria changes every score (it is criteria met out of{' '}
                    {impact.criteria_after}, not out of {impact.criteria_before}).
                  </>
                ) : null}
                {impact.rules_added.exclusions > 0 && (
                  <>
                    {' '}
                    Adding {impact.rules_added.exclusions}{' '}
                    {impact.rules_added.exclusions === 1 ? 'exclusion' : 'exclusions'}.
                  </>
                )}
                {impact.estimate.runs > 0 &&
                  impact.estimate.input_tokens !== null &&
                  impact.estimate.output_tokens !== null && (
                    <>
                      {' '}
                      Requalifying all of them uses about{' '}
                      <strong>
                        {impact.estimate.input_tokens.toLocaleString()} input and{' '}
                        {impact.estimate.output_tokens.toLocaleString()} output tokens
                      </strong>
                      {impact.estimate.cost_usd !== null
                        ? ' (about ' + formatUsd(impact.estimate.cost_usd) + ')'
                        : ''}
                      .
                    </>
                  )}
              </p>
            ) : null}
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={busy === 'publish'}
                onClick={() => setPublishOpen(false)}
              >
                Cancel
              </button>
              <ActionWithTip id="training.publish">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || impactLoading || !!impactError || busy === 'publish'}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => void publish()}
                >
                  {busy === 'publish' ? (
                    <Spinner text="Publishing…" />
                  ) : (
                    <>Publish version {nextVersion}</>
                  )}
                </button>
              </ActionWithTip>
            </div>
          </div>
        </Modal>
      )}
      {oldVersion && (
        <Modal
          title={'Training version ' + oldVersion.version}
          onClose={() => setOldVersion(null)}
          wide
        >
          <div className="source-preview">
            <h3>{oldVersion.snapshot.project.name}</h3>
            <p>{oldVersion.snapshot.rubric.summary}</p>
            {!!oldVersion.added_rules?.length && (
              <>
                <h4>Rules added from suggestions</h4>
                <ul>
                  {oldVersion.added_rules.map((rule) => (
                    <li key={rule.suggestion_id}>
                      <strong>{rule.kind === 'EXCLUSION' ? 'Exclusion' : 'Criterion'}:</strong>{' '}
                      {rule.rule_text}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h4>Positive criteria</h4>
            <ul>
              {oldVersion.snapshot.rubric.criteria.map((c) => (
                <li key={c}>{oldVersion.snapshot.rubric.required_criteria?.includes(c) && "Required · "}{c}</li>
              ))}
            </ul>
            <h4>Exclusions</h4>
            <ul>
              {oldVersion.snapshot.rubric.exclusions.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            {!!oldVersion.snapshot.rubric.categories?.length && (
              <>
                <h4>Service categories</h4>
                <ul>
                  {oldVersion.snapshot.rubric.categories.map((category) => (
                    <li key={category.name}>
                      <strong>{category.name}</strong>
                      {category.description && ': ' + category.description}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h4>Preserved source context</h4>
            {oldVersion.snapshot.sources.map((s) => (
              <details key={s.id}>
                <summary>{s.title}</summary>
                {s.url && <ExternalLink url={s.url} />}
                <pre>{s.content}</pre>
              </details>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
function ShieldCheckIcon() {
  return <CheckCircle2 size={19} className="green" />;
}
function SourceForm({
  mode,
  website,
  busy,
  requestError,
  onClose,
  onSubmit,
}: {
  mode: 'note' | 'website';
  website: string;
  busy: boolean;
  requestError: string;
  onClose: () => void;
  onSubmit: (data: Record<string, FormDataEntryValue>) => Promise<void>;
}) {
  const [error, setError] = useState('');
  return (
    <Modal
      title={mode === 'website' ? 'Capture website context' : 'Add research notes'}
      onClose={onClose}
    >
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          try {
            await onSubmit(Object.fromEntries(new FormData(e.currentTarget)));
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        {mode === 'website' ? (
          <>
            <p className="muted">
              Capture a public page as a source for your project training. Product, company and
              application pages work well.
            </p>
            <label>
              Website URL
              <input
                name="url"
                type="url"
                required
                defaultValue={website}
                placeholder="https://example.com/products"
                autoFocus
              />
            </label>
          </>
        ) : (
          <>
            <label>
              Source title
              <input
                name="title"
                required
                maxLength={200}
                placeholder="e.g. Ideal customer profile"
                autoFocus
              />
            </label>
            <label>
              Training notes
              <textarea
                name="content"
                rows={10}
                required
                minLength={40}
                maxLength={60000}
                placeholder="Describe your business, target customers, qualification criteria and examples…"
              />
            </label>
          </>
        )}
        {(error || requestError) && <Alert>{error || requestError}</Alert>}
        <div className="form-actions">
          <button className="button secondary" type="button" onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id={mode === 'website' ? 'training.add_website' : 'training.add_note'}>
            <button className="button primary" disabled={busy}>
              {busy ? (
                <Spinner text={mode === 'website' ? 'Reading website…' : 'Saving…'} />
              ) : mode === 'website' ? (
                'Capture website'
              ) : (
                'Add notes'
              )}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}
