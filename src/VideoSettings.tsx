import { videoLimits as limits } from '../shared/intro-video-limits';
import { useEffect, useRef, useState } from 'react';
import { Video } from 'lucide-react';
import type { Project } from '../shared/types';
import { api, date, json } from './api';
import { ActionWithTip, Alert, InfoTip, Modal, PageHelp, Spinner } from './ui';
import { VideoHostSettings } from './CompanyVideo';
import './VideoSettings.css';

type Notify = (text: string) => void;
interface Sender {
  facts: string[];
  person: string;
  title: string;
  website: string;
  email: string;
  also: string;
  reply: string;
  meeting_uae: string;
  meeting_other: string;
  say: string;
  logo: string;
}
const fields = [
  ['person', 'Person'],
  ['title', 'Job title'],
  ['website', 'Website'],
  ['email', 'Email'],
  ['also', 'Also line (optional)'],
  ['reply', 'Reply line'],
  ['meeting_uae', 'Meeting line for the UAE'],
  ['meeting_other', 'Meeting line for elsewhere'],
] as const;

export function VideoSettings({
  projects,
  initialProject,
  notify,
}: {
  projects: Project[];
  initialProject: number;
  notify: Notify;
}) {
  const [selected, select] = useState(initialProject);
  const project = projects.find((p) => p.id === selected) ?? projects[0];
  const [workspace, setWorkspace] = useState(false);
  const [senderDirty, setSenderDirty] = useState(false);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [pending, setPending] = useState<{ project: number; workspace: boolean }>();
  const scope = workspace || !project ? null : project.id;

  function switchTo(id: number, all: boolean) {
    if (id !== project?.id) setSenderDirty(false);
    if ((all ? null : id) !== scope) setRulesDirty(false);
    select(id);
    setWorkspace(all);
    setPending(undefined);
  }
  function choose(id: number, all: boolean) {
    if ((id !== project?.id && senderDirty) || ((all ? null : id) !== scope && rulesDirty))
      setPending({ project: id, workspace: all });
    else switchTo(id, all);
  }

  return (
    <div className="video-settings">
      <section className="panel video-fields" aria-label="Company videos">
        <div className="section-title">
          <h2>
            <Video size={20} /> Company videos
          </h2>
          <PageHelp
            compact
            id="settings:outreach"
            entry={{
              title: 'Sender details',
              short: 'Choose who appears in this project’s videos.',
              what: 'The narrator uses your approved lines and the meeting line for the company’s country.',
              how: [
                'Choose a project.',
                'Add one to three short facts about your team and a PNG logo.',
                'Check the reply and meeting lines, then save.',
              ],
            }}
          />
        </div>
        {project ? (
          <>
            <div className="video-actions">
              <label>
                Project
                <select
                  value={project.id}
                  onChange={(e) => choose(Number(e.target.value), workspace)}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <InfoTip id="settings.video_project" />
            </div>
            <h3>Sender details</h3>
            <SenderEditor
              key={project.id}
              projectId={project.id}
              notify={notify}
              onDirty={setSenderDirty}
            />
          </>
        ) : (
          <p>Create a project to set up sender details.</p>
        )}
      </section>
      <section className="panel video-fields" aria-label="Video rules">
        <div className="section-title">
          <h2>Video rules</h2>
          <PageHelp
            compact
            id="settings:outreach"
            entry={{
              title: 'Video rules',
              short: 'Set the writing style for future videos.',
              what: 'IMT checks project rules first, then workspace rules, then its own rules.',
              how: [
                'Choose which level to edit.',
                'Type the rules or load a Markdown file.',
                'Save a new version or use one from history.',
              ],
            }}
          />
        </div>
        <p className="muted">
          Fixed safety rules always win. Facts need a source. No prices or guarantees. Every demo
          needs a demo label.
        </p>
        {project && (
          <div className="video-actions">
            <label>
              Edit rules for
              <select
                value={workspace ? 'workspace' : 'project'}
                onChange={(e) => choose(project.id, e.target.value === 'workspace')}
              >
                <option value="project">This project · {project.name}</option>
                <option value="workspace">The workspace</option>
              </select>
            </label>
            <InfoTip id="settings.video_scope" />
          </div>
        )}
        <RulesEditor
          key={scope ?? 'workspace'}
          projectId={scope}
          notify={notify}
          onDirty={setRulesDirty}
          dirty={rulesDirty}
        />
      </section>
      <VideoHostSettings notify={notify} />
      {pending && (
        <Modal title="Discard changes?" onClose={() => setPending(undefined)}>
          <p>You have unsaved changes. Switching will discard the edits in the forms you leave.</p>
          <div className="video-actions">
            <ActionWithTip id="video.cancel">
              <button className="button secondary" onClick={() => setPending(undefined)}>
                Cancel
              </button>
            </ActionWithTip>
            <ActionWithTip id="video.discard">
              <button
                className="button danger"
                onClick={() => switchTo(pending.project, pending.workspace)}
              >
                Discard changes
              </button>
            </ActionWithTip>
          </div>
        </Modal>
      )}
    </div>
  );
}

type EditorProps = { projectId: number; notify: Notify; onDirty: (dirty: boolean) => void };

export async function readVideoLogo(file: File) {
  if (file.size > 1024 * 1024 || file.type !== 'image/png')
    throw new Error('Choose a PNG up to 1 MB.');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the logo.'));
    reader.onload = () => {
      const value = String(reader.result);
      if (!value.startsWith('data:image/png;base64,iVBORw0KGgo'))
        reject(new Error('Choose a valid PNG.'));
      else resolve(value);
    };
    reader.readAsDataURL(file);
  });
}

function SenderEditor({ projectId, notify, onDirty }: EditorProps) {
  const path = '/projects/' + projectId + '/video-sender';
  const [sender, setSender] = useState<Sender>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<Sender>(path, { signal: controller.signal })
      .then((data) =>
        setSender({
          ...data,
          meeting_uae:
            data.meeting_uae || "We're based in the UAE and happy to meet you in person.",
          meeting_other:
            data.meeting_other || 'We can meet on a video call in your business hours.',
        }),
      )
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [path]);
  function change(patch: Partial<Sender>) {
    onDirty(true);
    setSender((current) => current && { ...current, ...patch });
  }
  if (!sender) return error ? <Alert>{error}</Alert> : <Spinner text="Loading sender details…" />;
  return (
    <form
      className="video-fields"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        if (sender.person.trim().length + sender.title.trim().length > limits.personAndTitle) {
          setError(
            'Keep the person and job title to ' + limits.personAndTitle + ' characters combined.',
          );
          return;
        }
        if (!sender.logo) {
          setError('Choose a PNG logo first.');
          return;
        }
        setBusy(true);
        setError('');
        try {
          const facts = sender.facts.map((f) => f.trim()).filter(Boolean);
          setSender(await api<Sender>(path, { method: 'PUT', body: json({ ...sender, facts }) }));
          onDirty(false);
          notify('Sender details saved.');
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="video-fields" disabled={busy}>
        <legend>Approved lines about us · 1 to 3</legend>
        {[0, 1, 2].map((i) => (
          <input
            key={i}
            required={i === 0}
            maxLength={limits.approved}
            aria-label={'Approved line ' + (i + 1)}
            placeholder={i ? 'Optional' : 'One short fact about us'}
            value={sender.facts[i] ?? ''}
            onChange={(e) => {
              const facts = [0, 1, 2].map((index) =>
                i === index ? e.target.value : (sender.facts[index] ?? ''),
              );
              change({ facts });
            }}
          />
        ))}
      </fieldset>
      <div className="sender-details">
        {fields.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              disabled={busy}
              type={key === 'email' ? 'email' : 'text'}
              required={key !== 'also'}
              maxLength={
                key === 'also' ? limits.also : key === 'email' ? limits.email : limits.line
              }
              value={sender[key]}
              onChange={(e) => change({ [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label>
        Names and how to say them (optional)
        <textarea
          disabled={busy}
          rows={4}
          maxLength={1000}
          placeholder="Name = Nay-m"
          value={sender.say}
          onChange={(e) => change({ say: e.target.value })}
        />
        <small className="muted">One per line, like Name = Nay-m. Up to 20.</small>
      </label>
      <div className="video-actions">
        <label>
          Logo · PNG up to 1 MB
          <input
            type="file"
            accept="image/png,.png"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setError('');
              setBusy(true);
              try {
                change({ logo: await readVideoLogo(file) });
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
        <InfoTip id="settings.video_logo" />
        {sender.logo && <img src={sender.logo} alt="Logo preview" className="sender-logo" />}
      </div>
      {error && <Alert>{error}</Alert>}
      <div>
        <ActionWithTip id="settings.video_sender">
          <button className="button primary" disabled={busy}>
            Save sender details
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}

interface Version {
  id: number;
  version: number;
  title: string;
  source: 'UPLOADED' | 'EDITED' | 'RESTORED' | 'CLEARED';
  created_by: string;
  created_at: string;
}
export interface Rules {
  base_version: number;
  current: {
    scope: 'workspace' | 'project' | 'default';
    id: number | null;
    version: number;
    title: string;
    body: string;
  };
  history: Version[];
}
const root = '/video-rules';
export function activeRulesLabel(current: Rules['current']) {
  return current.scope === 'default'
    ? 'IMT’s own rules'
    : (current.scope === 'project' ? 'This project' : 'The workspace') +
        ' · Version ' +
        current.version +
        ' · ' +
        current.title;
}
export function rulePayload(
  project_id: number | null,
  base_version: number,
  body: string,
  title: string,
  uploaded: boolean,
) {
  return {
    project_id,
    base_version,
    body,
    title: title.trim() || 'Company video',
    source: uploaded ? 'UPLOADED' : 'EDITED',
  };
}

function RulesEditor({
  projectId,
  notify,
  onDirty,
  dirty,
}: Omit<EditorProps, 'projectId'> & { projectId: number | null; dirty: boolean }) {
  const [rules, setRules] = useState<Rules>();
  const [inherited, setInherited] = useState<Rules['current']['scope']>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [uploaded, setUploaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<Version & { body: string }>();
  const [reset, setReset] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const path = root + (projectId ? '?project_id=' + projectId : '');
  const level = projectId ? 'project' : 'workspace';
  useEffect(() => {
    const controller = new AbortController();
    if (projectId) {
      api<Rules>(root, { signal: controller.signal })
        .then((data) => setInherited(data.current.scope))
        .catch(() => setInherited(undefined));
    }
    api<Rules>(path, { signal: controller.signal })
      .then((data) => {
        setRules(data);
        setBody(data.current.body);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [path, projectId]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function replace(result: Rules) {
    setRules(result);
    setBody(result.current.body);
    setTitle('');
    setUploaded(false);
    onDirty(false);
    notify('Video rules updated.');
  }
  function restore(version: Version) {
    if (!rules) return;
    if (version.source === 'CLEARED') {
      setReset(true);
      return;
    }
    const base_version = rules.base_version;
    void run(async () =>
      replace(
        await api<Rules>(root + '/' + version.id + '/restore', {
          method: 'POST',
          body: json({ base_version }),
        }),
      ),
    );
  }
  const resetLabel =
    !projectId || inherited === 'default'
      ? 'Go back to IMT’s own rules'
      : inherited === 'workspace'
        ? 'Use workspace rules'
        : 'Use inherited rules';
  const feedback = error && (
    <Alert>
      {error}{' '}
      <ActionWithTip id="video.refresh">
        <button
          className="text-button"
          type="button"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const fresh = await api<Rules>(path);
              setRules(fresh);
              if (!dirty) setBody(fresh.current.body);
            })
          }
        >
          Refresh
        </button>
      </ActionWithTip>
    </Alert>
  );
  if (!rules) return feedback || <Spinner text="Loading rules…" />;
  return (
    <>
      <div>
        Active rules · <strong>{activeRulesLabel(rules.current)}</strong>
      </div>
      {projectId === null && (
        <small className="muted">These apply to projects without their own rules.</small>
      )}
      <label>
        Rules for new videos
        <textarea
          className="video-rule-text"
          rows={16}
          maxLength={40000}
          disabled={busy}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            onDirty(true);
          }}
        />
      </label>
      <div className="video-actions">
        <input
          hidden
          type="file"
          accept=".md"
          ref={fileInput}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            void run(async () => {
              if (!/\.md$/i.test(file.name) || file.size > 160004)
                throw new Error('Choose a .md file with up to 40,000 characters.');
              const text = (await file.text()).replace(/\r\n/g, '\n');
              if (!text.trim() || text.length > 40000)
                throw new Error('Use 1 to 40,000 characters.');
              setBody(text);
              setUploaded(true);
              onDirty(true);
            });
          }}
        />
        <ActionWithTip id="settings.video_upload">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            Upload .md file
          </button>
        </ActionWithTip>
        <small className="muted">Replaces the editor text. Save to use it.</small>
      </div>
      <label>
        Version title (optional)
        <input
          maxLength={120}
          value={title}
          disabled={busy}
          onChange={(e) => {
            setTitle(e.target.value);
            onDirty(true);
          }}
        />
      </label>
      {feedback}
      <div className="video-actions">
        <ActionWithTip id="settings.video_version">
          <button
            type="button"
            className="button primary"
            disabled={busy || !body.trim()}
            onClick={() =>
              void run(async () => {
                replace(
                  await api<Rules>(root, {
                    method: 'PUT',
                    body: json(rulePayload(projectId, rules.base_version, body, title, uploaded)),
                  }),
                );
              })
            }
          >
            Save as a new version
          </button>
        </ActionWithTip>
        <ActionWithTip id="settings.video_reset">
          <button
            type="button"
            className="button secondary"
            disabled={busy || rules.current.scope !== level || dirty}
            onClick={() => setReset(true)}
          >
            {resetLabel}
          </button>
        </ActionWithTip>
        {dirty && (
          <ActionWithTip id="video.discard">
            <button
              type="button"
              disabled={busy}
              className="text-button"
              onClick={() => {
                setBody(rules.current.body);
                setTitle('');
                setUploaded(false);
                onDirty(false);
              }}
            >
              Discard changes
            </button>
          </ActionWithTip>
        )}
      </div>
      {reset && (
        <Modal title={resetLabel + '?'} onClose={() => setReset(false)}>
          <p>
            {projectId
              ? 'This project will use the workspace rules if set, otherwise IMT’s own rules.'
              : 'Projects without their own rules will use IMT’s own rules.'}{' '}
            Previous versions stay in history.
          </p>
          <div className="video-actions">
            <ActionWithTip id="video.cancel">
              <button type="button" className="button secondary" onClick={() => setReset(false)}>
                Cancel
              </button>
            </ActionWithTip>
            <ActionWithTip id="settings.video_reset">
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  setReset(false);
                  void run(async () =>
                    replace(
                      await api<Rules>(root, {
                        method: 'DELETE',
                        body: json({ project_id: projectId, base_version: rules.base_version }),
                      }),
                    ),
                  );
                }}
              >
                {resetLabel}
              </button>
            </ActionWithTip>
          </div>
        </Modal>
      )}
      <h3>Version history · {projectId ? 'This project' : 'The workspace'}</h3>
      {!rules.history.length && <p className="muted">No saved versions at this level yet.</p>}
      {rules.history.map((v) => (
        <div key={v.id} className="video-actions video-version">
          <div>
            <strong>
              Version {v.version} · {v.title}
            </strong>
            <br />
            <small className="muted">
              {v.created_by} · {date(v.created_at)}
            </small>
          </div>
          <ActionWithTip id="settings.video_view">
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setView(await api<Version & { body: string }>(root + '/' + v.id)),
                )
              }
            >
              View
            </button>
          </ActionWithTip>
          <ActionWithTip id="settings.video_restore">
            <button
              type="button"
              className="button secondary"
              disabled={busy || dirty || rules.current.id === v.id}
              onClick={() => restore(v)}
            >
              Use this version
            </button>
          </ActionWithTip>
        </div>
      ))}
      {view && (
        <Modal
          title={'Version ' + view.version + ' · ' + view.title}
          wide
          onClose={() => setView(undefined)}
        >
          <pre className="video-version-body">
            {view.body || 'This version uses inherited rules.'}
          </pre>
          <ActionWithTip id="settings.video_restore">
            <button
              type="button"
              className="button primary"
              disabled={busy || dirty || rules.current.id === view.id}
              onClick={() => {
                setView(undefined);
                restore(view);
              }}
            >
              Use this version
            </button>
          </ActionWithTip>
        </Modal>
      )}
    </>
  );
}
