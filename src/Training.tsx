import { useEffect, useRef, useState, type FormEvent } from 'react';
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
import { api, date, json } from './api';
import {
  DuplicateFlag,
  DuplicateSources,
  NotAddedAgain,
  ReadingNow,
} from './TrainingLibraryStatus';
import { Alert, Badge, Empty, ExternalLink, GrowingTextarea, Modal, Spinner } from './ui';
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

interface Version {
  version: number;
  revision: number;
  created_at: string;
  created_by: string;
}
type Editor = {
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
  const base = '/projects/' + project.id;
  const [sources, setSources] = useState<Source[]>([]),
    [versions, setVersions] = useState<Version[]>([]),
    [loading, setLoading] = useState(true);
  const [editor, setEditor] = useState<Editor>(edit(project.rubric)),
    [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [mode, setMode] = useState<'note' | 'website' | 'template' | null>(null);
  const [preview, setPreview] = useState<Source | null>(null),
    [remove, setRemove] = useState<Source | null>(null);
  const [oldVersion, setOldVersion] = useState<{
    version: number;
    snapshot: TrainingSnapshot;
  } | null>(null);
  const [analyses, setAnalyses] = useState<
    Array<{ id: number; rubric: Rubric; revision: number; created_at: string }>
  >([]);
  const fileRef = useRef<HTMLInputElement>(null);
  // What happened to each upload, how the published rules played out, and the published
  // version itself, for showing what a draft changes. None of these blocks the page.
  const [uploads, setUploads] = useState<SourceUpload[]>([]),
    [uploadsKey, setUploadsKey] = useState(0),
    [graph, setGraph] = useState<TrainingGraph | null>(null),
    [published, setPublished] = useState<TrainingSnapshot | null>(null),
    [trained, setTrained] = useState(false);
  const graphRef = useRef<HTMLElement>(null);
  // Sources that repeat another, for the flag on each row and "Remove duplicates".
  const [duplicates, setDuplicates] = useState<SourceDuplicate[]>([]);
  useEffect(() => {
    let cancelled = false;
    api<SourceUpload[]>(base + '/training/uploads')
      .then((data) => !cancelled && setUploads(data))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [project.id, project.revision, uploadsKey]);
  useEffect(() => {
    let cancelled = false;
    api<SourceDuplicate[]>(base + '/training/duplicates')
      .then((data) => !cancelled && setDuplicates(data))
      .catch(() => !cancelled && setDuplicates([]));
    return () => {
      cancelled = true;
    };
  }, [project.id, project.revision]);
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
    api<TrainingGraph>(base + '/training/graph')
      .then((data) => !cancelled && setGraph(data))
      .catch((e) => !cancelled && setError(e.message));
    if (project.active_version)
      api<{ snapshot: TrainingSnapshot }>(base + '/training/versions/' + project.active_version)
        .then((data) => !cancelled && setPublished(data.snapshot))
        .catch((e) => !cancelled && setError(e.message));
    else setPublished(null);
    return () => {
      cancelled = true;
    };
  }, [project.id, project.active_version]);
  const publishedHashes = published ? new Set(published.sources.map((s) => s.sha256)) : null;
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api<{ sources: Source[]; versions: Version[] }>(base),
      api<typeof analyses>(base + '/training/analyses'),
    ])
      .then(([data, history]) => {
        if (!cancelled) {
          setSources(data.sources);
          setVersions(data.versions);
          setAnalyses(history);
          setEditor(edit(project.rubric));
          setDirty(false);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.revision, project.active_version]);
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
      setEditor(edit(result.rubric));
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
  async function publish() {
    await perform('publish', async () => {
      await api(base + '/training/publish', {
        method: 'POST',
        body: json({ revision: project.revision }),
      });
      onChange();
      notify('Training published. Leads can now be qualified against this version.');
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
      <div className="page-heading">
        <div>
          <span className="eyebrow">KNOWLEDGE BEFORE QUALIFICATION</span>
          <h1>Train with what you know.</h1>
          <p>The sources and rules that guide every qualification for {project.name}.</p>
        </div>
        <Badge value={ready ? 'ready' : 'draft'}>
          {ready
            ? 'Published · v' + project.active_version
            : 'Draft · revision ' + project.revision}
        </Badge>
      </div>
      {error && <Alert>{error}</Alert>}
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
                Source library <span>{sources.length}</span>
              </h2>
              <span className="muted">Project knowledge</span>
            </div>
            <div className="source-actions">
              <button
                className="button secondary"
                disabled={readOnly || !!busy}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => fileRef.current?.click()}
              >
                <Upload size={16} />
                Upload document
              </button>
              <button
                className="button secondary"
                disabled={readOnly || !!busy}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setMode('website')}
              >
                <Globe size={16} />
                Add website
              </button>
              <button
                className="button secondary"
                disabled={readOnly || !!busy}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setMode('note')}
              >
                <Plus size={16} />
                Write notes
              </button>
              <button
                className="button secondary"
                disabled={readOnly || !!busy}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setMode('template')}
              >
                <ClipboardList size={16} />
                Add criteria document
              </button>
              <input
                ref={fileRef}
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
            {loading ? (
              <Spinner text="Loading source library…" />
            ) : sources.length ? (
              <div className="source-list">
                {sources.map((source) => (
                  <div className="source-item" key={source.id}>
                    <span className={'source-icon ' + source.kind}>
                      {source.kind === 'website' ? <Globe size={21} /> : <FileText size={21} />}
                    </span>
                    <div>
                      <button className="source-title" onClick={() => setPreview(source)}>
                        {source.title}
                      </button>
                      <small>
                        {source.kind === 'website'
                          ? 'Website snapshot'
                          : source.kind === 'document'
                            ? 'Training document'
                            : 'Research notes'}
                      </small>
                      <SourceStatus
                        source={source}
                        upload={uploads.find(
                          (item) => item.source_id === source.id && item.status === 'READ',
                        )}
                        publishedHashes={publishedHashes}
                        activeVersion={project.active_version}
                      />
                      <DuplicateFlag duplicate={duplicates.find((item) => item.id === source.id)} />
                      <span className="source-date">Added {date(source.created_at)}</span>
                    </div>
                    <button
                      className="icon-button"
                      title={readOnly ? readOnlyTip : 'Remove source'}
                      aria-label={'Remove ' + source.title}
                      disabled={readOnly || !!busy}
                      onClick={() => setRemove(source)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <Empty icon={<FileText size={26} />} title="Give your research some context">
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
                <button className="text-button" onClick={onEditProject}>
                  Edit project context
                </button>
              )}
            </div>
          </section>
          {!ready && (
            <section className="panel training-checklist">
              <div className="section-title">
                <h2>Ready to qualify?</h2>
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
            {versions.length ? (
              shownVersions.map((version) => (
                <button
                  key={version.version}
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
                  </span>
                  <ArrowRight size={16} />
                </button>
              ))
            ) : (
              <p className="muted">Your first published version will appear here.</p>
            )}
            {versions.length > versionPreview && (
              <button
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
              </button>
            )}
            {analyses.length > 0 && (
              <details>
                <summary>Previous training analyses ({analyses.length})</summary>
                {analyses.map((item) => (
                  <button
                    className="analysis-history"
                    key={item.id}
                    disabled={!!busy}
                    onClick={() => {
                      setEditor(edit(item.rubric));
                      setDirty(true);
                      notify(
                        'Previous proposal loaded into the editor. Review it against the current sources.',
                      );
                    }}
                  >
                    {date(item.created_at)} · source revision {item.revision}
                    <ArrowRight size={14} />
                  </button>
                ))}
              </details>
            )}
          </section>
        </div>
        <section className="panel rubric-panel">
          <div className="section-title">
            <div>
              <span className="eyebrow">THE QUALIFICATION STANDARD</span>
              <h2>Project training rules</h2>
            </div>
            <Sparkles size={21} />
          </div>
          <p className="muted">
            Train AI reads every source and drafts updated rules, or write them yourself. Nothing
            is used for qualification until you approve and publish it.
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
          <button
            type="button"
            className="text-button graph-link"
            onClick={() => graphRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            See the graph view
          </button>
          <form onSubmit={save} className="form-stack">
            <label>
              Business context & ideal customer
              <GrowingTextarea
                rows={5}
                value={editor.summary}
                onChange={(e) => update('summary', e.target.value)}
                placeholder="What is this project looking for, and why?"
                maxLength={6000}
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
                required
              />
            </label>
            <label>
              Exclusion rules
              <small>One exclusion per line. A supported exclusion can disqualify a lead.</small>
              <GrowingTextarea
                rows={6}
                value={editor.exclusions}
                onChange={(e) => update('exclusions', e.target.value)}
                placeholder="Direct competitor manufacturing the same product…"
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
              />
            </label>
            <div className="rubric-footer">
              <span className="fine-print">
                {dirty ? 'You have unsaved draft changes.' : 'Draft saved.'}
              </span>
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
            </div>
          </form>
          {ready && !dirty ? (
            <div className="publish-box is-live">
              <CheckCircle2 size={20} />
              <div>
                <strong>Training v{project.active_version} is live</strong>
                <p>
                  Every qualification runs against this version. Edit the rules and save to prepare
                  the next one.
                </p>
                {/* Leads judged on an earlier version, and the job that brings them onto this one. */}
                <QualificationJob project={project} notify={notify} variant="training" />
              </div>
            </div>
          ) : (
            <div className="publish-box">
              <div>
                <strong>{ready ? 'Unsaved changes' : 'Approve this training version'}</strong>
                <p>
                  {ready
                    ? 'Save your changes to start a new version, then review and publish it.'
                    : dirty
                      ? 'Save your draft before publishing.'
                      : blocker ||
                        'Confirm that the sources and rules reflect how this project should qualify leads.'}
                </p>
              </div>
              {!ready && openQuestions > 0 && (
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
              )}
              <button
                className="button primary"
                disabled={readOnly || !!busy || dirty || ready || !checklist.every((c) => c.done)}
                title={readOnly ? readOnlyTip : undefined}
                onClick={publish}
              >
                {busy === 'publish' ? (
                  <Spinner />
                ) : (
                  <>
                    <CheckCircle2 size={16} />
                    Approve &amp; publish
                  </>
                )}
              </button>
            </div>
          )}
        </section>
      </div>
      <SuggestedRules projectId={project.id} user={user} notify={notify} />
      <section className="panel training-graph-panel" ref={graphRef} aria-labelledby="graph-title">
        <div className="section-title">
          <div>
            <span className="eyebrow">GRAPH VIEW</span>
            <h2 id="graph-title">How the training connects</h2>
          </div>
        </div>
        <p className="muted">
          {dirty
            ? 'Your sources, the draft rules in the editor, and how the leads qualified on the published version came out on each rule.'
            : 'Your sources, the rules, and how the leads qualified on the published version came out on each rule.'}
        </p>
        <TrainingGraphView
          sources={sources}
          graph={graph}
          draft={{
            summary: editor.summary,
            criteria: lines(editor.criteria),
            exclusions: lines(editor.exclusions),
          }}
        />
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
            <h4>Positive criteria</h4>
            <ul>
              {oldVersion.snapshot.rubric.criteria.map((c) => (
                <li key={c}>{c}</li>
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
          <button className="button primary" disabled={busy}>
            {busy ? (
              <Spinner text={mode === 'website' ? 'Reading website…' : 'Saving…'} />
            ) : mode === 'website' ? (
              'Capture website'
            ) : (
              'Add notes'
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
