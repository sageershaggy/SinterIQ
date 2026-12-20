import { TipButton } from './ui/InfoTip';
﻿import { useEffect, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { Project, CriteriaTemplate } from '../shared/types';
import type { ProjectAiMemberResponse } from '../shared/project-ai';
import type { MailboxPublic } from '../shared/mailbox';
import type { SetupState, SetupKey } from '../shared/onboarding';
import { setupPath, type useOnboarding } from './useOnboarding';
import { api, json } from './api';
import { ActionWithTip, PageHelp } from './ui';
import { WorkspaceSettings } from './WorkspaceSettings';
import { BrandSettings } from './BrandSettings';
import { MailboxSettings } from './MailboxSettings';
import { InviteUser } from './Settings';
import './Onboarding.css';

type Notify = (message: string) => void;
const post = <T,>(path: string, body: object = {}) =>
  api<T>(path, { method: 'POST', body: json(body) });
export default function Onboarding({
  setup,
  projects,
  notify,
  onRefresh,
}: {
  setup: ReturnType<typeof useOnboarding>;
  projects: Project[];
  notify: Notify;
  onRefresh: () => void;
}) {
  const { state, recheck } = setup;
  const [open, setOpen] = useState<SetupKey | null>();
  const [invite, setInvite] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const project = projects.find((p) => p.id === state?.project_id);
  const current = open === undefined ? state?.next_key : open;
  const saved: Notify = (message) => {
    notify(message);
    recheck();
  };
  async function update(action: 'complete' | 'skip' | 'dismiss', key?: SetupKey) {
    setSaving(true);
    setError('');
    try {
      const data = await post<SetupState>(setupPath + '/' + action, { key });
      recheck();
      if (action === 'skip') setOpen(data.next_key);
      else window.location.hash = action === 'complete' ? 'today' : 'projects';
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="setup-checklist">
      <div className="page-heading">
        <div>
          <h1>Setup checklist</h1>
          <p>Return any time from Settings. Progress follows your saved changes.</p>
        </div>
        <ActionWithTip id="welcome.refresh">
          <button className="button" onClick={recheck}>
            Refresh progress
          </button>
        </ActionWithTip>
      </div>
      <PageHelp id="welcome" role="admin" />
      {(error || setup.error) && <p role="alert">{error || setup.error}</p>}
      {!state && !setup.error && <p role="status">Checking setup…</p>}
      {state && (
        <>
          {state.steps.map(({ key, title, detail, done, skipped }, index) => (
            <article key={key} className="setup-card">
              <TipButton
                tip="Show or hide instructions for this setup step."
                type="button"
                className="setup-summary"
                aria-expanded={key === current}
                onClick={() => setOpen(current === key ? null : key)}
              >
                <span className="setup-number">
                  {done ? <Check size={18} aria-label="Done" /> : index + 1}
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>{detail}</small>
                </span>
                <span>
                  {done ? 'Done' : skipped ? 'Skipped' : index < 2 ? 'Required' : 'Optional'}
                </span>
                <ChevronDown size={16} />
              </TipButton>
              {key === current && (
                <div className="setup-body">
                  {key === 'company' && (
                    <>
                      <WorkspaceSettings readOnly={false} notify={saved} />
                      <BrandSettings projects={projects} notify={saved} />
                    </>
                  )}
                  {key === 'project' && (
                    <ProjectStep
                      project={project}
                      trainingAiReady={state.training_ai_ready}
                      notify={saved}
                      onRefresh={onRefresh}
                    />
                  )}
                  {key === 'mailbox' &&
                    (project ? (
                      <MailboxStep project={project} notify={saved} recheck={recheck} />
                    ) : (
                      <p>Create a project before adding a mailbox.</p>
                    ))}
                  {key === 'import' &&
                    (project ? (
                      <div className="setup-actions">
                        {[
                          ['import', 'Import'],
                          ['discover', 'Discover'],
                          ['add', 'Add one'],
                        ].map(([action, label]) => (
                          <a
                            key={action}
                            className="button"
                            href={'#projects/' + project.id + '/leads?setup=' + action}
                          >
                            {label}
                          </a>
                        ))}
                      </div>
                    ) : (
                      <p>Create a project before adding companies.</p>
                    ))}
                  {key === 'team' && (
                    <>
                      <p>
                        Invite a Manager, BDA or Sales colleague. The checklist counts active
                        accounts.
                      </p>
                      <ActionWithTip id="welcome.invite">
                        <button className="button" onClick={() => setInvite(true)}>
                          Invite a teammate
                        </button>
                      </ActionWithTip>
                      {invite && (
                        <InviteUser
                          projects={projects}
                          onClose={() => setInvite(false)}
                          onInvited={(_, emailed) => {
                            setInvite(false);
                            saved(
                              emailed
                                ? 'Invitation sent.'
                                : 'Invitation created. Check system email in Settings.',
                            );
                          }}
                        />
                      )}
                    </>
                  )}
                  <div className="setup-actions">
                    {done && index < 4 && (
                      <ActionWithTip id="welcome.continue">
                        <button
                          className="button primary"
                          onClick={() => setOpen(state.steps[index + 1].key)}
                        >
                          Continue
                        </button>
                      </ActionWithTip>
                    )}
                    {!done && !skipped && index >= 2 && (
                      <ActionWithTip id="welcome.skip">
                        <button
                          disabled={saving}
                          className="text-button"
                          onClick={() => update('skip', key)}
                        >
                          Skip for now
                        </button>
                      </ActionWithTip>
                    )}
                  </div>
                </div>
              )}
            </article>
          ))}
          <div className="setup-actions">
            <ActionWithTip id="welcome.finish">
              <button
                className="button primary"
                disabled={saving || !state.steps[0].done || !state.steps[1].done}
                onClick={() => update('complete')}
              >
                Finish setup
              </button>
            </ActionWithTip>
            <ActionWithTip id="welcome.dismiss">
              <button className="text-button" disabled={saving} onClick={() => update('dismiss')}>
                Leave setup
              </button>
            </ActionWithTip>
          </div>
        </>
      )}
    </section>
  );
}

function ProjectStep({
  project,
  trainingAiReady,
  notify,
  onRefresh,
}: {
  project?: Project;
  trainingAiReady?: boolean;
  notify: Notify;
  onRefresh: () => void;
}) {
  const [templates, setTemplates] = useState<CriteriaTemplate[]>([]);
  const [template, setTemplate] = useState('');
  const [projectAi, setProjectAi] = useState<ProjectAiMemberResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latest, setLatest] = useState<Project>();
  const active = latest ?? project;
  useEffect(() => {
    let alive = true;
    if (!active) {
      setProjectAi(null);
      api<CriteriaTemplate[]>('/criteria-templates')
        .then((items) => {
          if (alive) setTemplates(items);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    } else {
      api<ProjectAiMemberResponse>('/projects/' + active.id + '/ai')
        .then((info) => {
          if (alive) setProjectAi(info);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    }
    return () => {
      alive = false;
    };
  }, [active?.id, trainingAiReady]);
  const aiReady = projectAi ? projectAi.ai_ready : Boolean(trainingAiReady);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
      onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {active ? (
        <>
          <p>
            Capture the website for {active.name}, then draft rules and review them before
            publishing.
          </p>
          <div className="setup-actions">
            <ActionWithTip id="welcome.capture_website">
              <button
                disabled={busy || !active.website}
                className="button"
                onClick={() =>
                  run(async () => {
                    const base = '/projects/' + active.id;
                    await post(base + '/sources/website', {
                      url: active.website,
                      revision: active.revision,
                    });
                    setLatest((await api<{ project: Project }>(base)).project);
                    notify('Website captured.');
                  })
                }
              >
                Capture the website
              </button>
            </ActionWithTip>
            <ActionWithTip id="welcome.draft_rules">
              <button
                disabled={busy || !aiReady}
                className="button"
                onClick={() =>
                  run(async () => {
                    await post('/projects/' + active.id + '/training/analyze', {
                      revision: active.revision,
                    });
                    notify('Rules drafted. Review them in Training.');
                  })
                }
              >
                Draft rules with AI
              </button>
            </ActionWithTip>
            <ActionWithTip id="welcome.review_publish">
              <a className="button" href={'#projects/' + active.id + '/training'}>
                Review and publish
              </a>
            </ActionWithTip>
          </div>
          {!active.website && <p>Add a website in project settings first.</p>}
          {!aiReady && (
            <p>
              {projectAi?.ai_suspended ? (
                'AI is currently paused on this server.'
              ) : projectAi?.source === 'project_key' || projectAi?.source_allowed === false ? (
                <>
                  To draft rules, add this project’s AI key in{' '}
                  <a href={'#projects/' + active.id + '/overview'}>Project settings</a>.
                </>
              ) : (
                <>
                  To draft rules, add an AI key in{' '}
                  <a href="#settings?section=ai-provider">Settings</a>.
                </>
              )}
            </p>
          )}
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void run(async () => {
              const created = await post<Project>(setupPath + '/project', {
                name: data.get('name'),
                description: data.get('description'),
                website: data.get('website'),
                template: template || undefined,
              });
              setLatest(created);
              notify('Project created.');
            });
          }}
        >
          <label>
            Project name
            <input required name="name" maxLength={120} />
          </label>
          <label>
            Website
            <input required name="website" type="url" placeholder="https://example.org" />
          </label>
          <label>
            Describe your ideal customer
            <textarea required name="description" rows={4} maxLength={4000} />
          </label>
          <label>
            Start from
            <select value={template} onChange={(e) => setTemplate(e.target.value)}>
              <option value="">Blank</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          {template && <p>{templates.find((t) => t.id === template)?.summary}</p>}
          <ActionWithTip id="welcome.create_project">
            <button className="button primary" disabled={busy}>
              Create project
            </button>
          </ActionWithTip>
        </form>
      )}
      {busy && <p role="status">Working…</p>}
    </>
  );
}

function MailboxStep({
  project,
  notify,
  recheck,
}: {
  project: Project;
  notify: Notify;
  recheck: () => void;
}) {
  const [items, setItems] = useState<MailboxPublic[]>();
  const [selected, setSelected] = useState<number | null>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    api<{ items: MailboxPublic[] }>('/projects/' + project.id + '/mailboxes')
      .then((data) => {
        if (current) {
          setItems(data.items);
          setError('');
        }
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [project.id, version]);
  const id = selected === undefined ? (items?.[0]?.id ?? null) : selected;
  function refresh() {
    setVersion((v) => v + 1);
    recheck();
  }
  return (
    <>
      <p>
        Add a mailbox for {project.name} to send email. Save it and check DNS. You can do this
        later.
      </p>
      {error && <p role="alert">{error}</p>}
      {items && (
        <>
          {!!items.length && (
            <label>
              Mailbox
              <select
                value={id ?? ''}
                onChange={(e) => setSelected(Number(e.target.value) || null)}
              >
                <option value="">New mailbox</option>
                {items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.from_email}
                  </option>
                ))}
              </select>
            </label>
          )}
          <MailboxSettings
            key={id ?? 'new'}
            project={project}
            mailboxId={id}
            notify={notify}
            onSaved={(m) => {
              if (m) setSelected(m.id);
              refresh();
            }}
            onDeleted={() => {
              setSelected(undefined);
              refresh();
            }}
          />
        </>
      )}
    </>
  );
}
