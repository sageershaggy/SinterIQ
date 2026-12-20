import crypto from 'node:crypto';
import type { Express } from 'express';
import { z } from 'zod';
import type { Project } from '../shared/types';
import type { SetupState, SetupKey } from '../shared/onboarding';
import { assertCanAdd } from './limits';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { checkedUrl } from './network';
import { projectSchema, HttpError } from './validation';
import { criteriaTemplate } from './criteria-templates';
import type { createTrainingLibrary } from './training-library';

type ReadProject = (db: DB, id: number) => Project;
export function createWorkspaceProject(
  db: DB,
  body: unknown,
  actor: string,
  getProject: ReadProject,
) {
  const input = projectSchema.parse(body);
  assertCanAdd(db, 'projects');
  if (input.website) checkedUrl(input.website);
  const aiUid = crypto.randomBytes(16).toString('hex');
  const id = Number(
    db
      .prepare(
        'INSERT INTO projects (name,description,website,weak_site_opportunity,ai_uid,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run(
        input.name,
        input.description,
        input.website,
        Number(input.weak_site_opportunity ?? false),
        aiUid,
        now(),
        now(),
      ).lastInsertRowid,
  );
  audit(db, id, actor, 'project.created', input.name);
  return getProject(db, id);
}

type Choices = { skipped?: SetupKey[]; dismissed_at?: string };
function profile(db: DB) {
  const row = db
    .prepare('SELECT company_name,onboarded_at,onboarding_json FROM workspace_profile WHERE id=1')
    .get() as { company_name: string; onboarded_at: string | null; onboarding_json: string };
  return { ...row, choices: JSON.parse(row.onboarding_json) as Choices };
}
function progress(db: DB, manager: number): SetupState {
  const { company_name, onboarded_at, choices } = profile(db);
  const count = (sql: string, ...args: number[]) =>
    Number(
      db
        .prepare(sql)
        .pluck()
        .get(...args),
    );
  const brands = count(
    "SELECT COUNT(*) FROM brands WHERE archived_at IS NULL AND trim(name)<>'' AND json_array_length(services_json)>0",
  );
  const project = db
    .prepare(
      `SELECT p.id,p.name,(p.website<>'' AND p.active_version IS NOT NULL AND EXISTS
 (SELECT 1 FROM sources s WHERE s.project_id=p.id AND s.kind IN ('note','document'))) AS ready
 FROM projects p WHERE p.archived_at IS NULL ORDER BY ready DESC,p.id LIMIT 1`,
    )
    .get() as { id: number; name: string; ready: number } | undefined;
  const mailboxes = count(`SELECT COUNT(*) FROM mailboxes m JOIN projects p ON m.project_id=p.id
 WHERE p.archived_at IS NULL AND m.dns_checked_at<>'' AND 'fail' NOT IN (m.spf_status,m.dkim_status,m.dmarc_status)`);
  const leads = project
    ? count('SELECT COUNT(*) FROM leads WHERE project_id=? AND archived_at IS NULL', project.id)
    : 0;
  const others = count(
    'SELECT COUNT(*) FROM accounts WHERE id<>? AND active=1 AND removed_at IS NULL',
    manager,
  );
  const steps: SetupState['steps'] = [];
  function step(key: SetupKey, title: string, done: boolean, detail: string) {
    steps.push({ key, title, done, detail, skipped: !done && !!choices.skipped?.includes(key) });
  }
  step(
    'company',
    'Company and offers',
    !!company_name.trim() && brands > 0,
    (company_name || 'Company name missing') + ' · ' + brands + ' brands with services',
  );
  step(
    'project',
    'First project',
    !!project?.ready,
    project
      ? project.name + (project.ready ? ' · Published' : ' · Setup pending')
      : 'Create a project and publish its rules',
  );
  step('mailbox', 'Mailbox', mailboxes > 0, mailboxes + ' mailboxes checked without DNS failures');
  step(
    'import',
    'First list',
    leads > 0,
    leads + ' companies' + (project ? ' in ' + project.name : ''),
  );
  step('team', 'Team', others > 0, others + ' other active accounts');
  const complete = !!onboarded_at || steps.every((s) => s.done);
  const dismissed = !!choices.dismissed_at;
  return {
    steps,
    complete,
    dismissed,
    next_key: steps.find((s) => !s.done && !s.skipped)?.key ?? null,
    project_id: project?.id ?? null,
    auto_open:
      !complete &&
      !dismissed &&
      !others &&
      !project &&
      !count('SELECT COUNT(*) FROM projects') &&
      !count('SELECT COUNT(*) FROM accounts WHERE id<>?', manager),
  };
}

type Dependencies = {
  trainingReady: (id: number) => boolean;
  db: DB;
  getProject: ReadProject;
  addSource: (
    project: Project,
    source: {
      kind: 'document' | 'note';
      title: string;
      content: string;
      filename?: string;
      original?: Buffer;
      mime?: string;
    },
    actor: string,
  ) => unknown;
  trainingLibrary: Pick<ReturnType<typeof createTrainingLibrary>, 'recordUpload'>;
};
export function installOnboarding(
  app: Express,
  { db, getProject, addSource, trainingLibrary, trainingReady }: Dependencies,
) {
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('workspace_profile') WHERE name='onboarding_json'")
      .get()
  )
    db.exec("ALTER TABLE workspace_profile ADD COLUMN onboarding_json TEXT NOT NULL DEFAULT '{}'");
  const base = '/api/workspace/onboarding';
  app.use(base, adminOnly, (req, _res, next) => {
    if (req.viewAs) throw new HttpError(403, 'End View as to manage setup.');
    next();
  });
  app.get(base, (req, res) => {
    const state = progress(db, req.user.id);
    res.json({
      ...state,
      training_ai_ready: state.project_id !== null && trainingReady(state.project_id),
    });
  });
  function save(change: (choices: Choices) => void) {
    const { choices } = profile(db);
    change(choices);
    db.prepare('UPDATE workspace_profile SET onboarding_json=? WHERE id=1').run(
      JSON.stringify(choices),
    );
  }
  app.post(base + '/skip', (req, res) => {
    const { key } = z
      .object({ key: z.enum(['mailbox', 'import', 'team']) })
      .strict()
      .parse(req.body);
    save((c) => {
      c.skipped = Array.from(new Set([...(c.skipped ?? []), key]));
    });
    res.json(progress(db, req.user.id));
  });
  app.post(base + '/dismiss', (req, res) => {
    save((c) => {
      c.dismissed_at = now();
    });
    res.json(progress(db, req.user.id));
  });
  app.post(base + '/complete', (req, res) => {
    db.transaction(() => {
      if (
        progress(db, req.user.id)
          .steps.slice(0, 2)
          .some((s) => !s.done)
      )
        throw new HttpError(409, 'Complete company and project setup first.');
      const result = db
        .prepare('UPDATE workspace_profile SET onboarded_at=? WHERE id=1 AND onboarded_at IS NULL')
        .run(now());
      if (result.changes)
        audit(db, null, req.user.name, 'workspace.onboarded', 'Workspace setup completed');
    })();
    res.json(progress(db, req.user.id));
  });
  app.post(base + '/project', (req, res) => {
    const { template, ...body } = z
      .object({
        name: z.string(),
        website: z.string().trim().min(1),
        description: z.string().trim().min(1),
        template: z.string().min(1).max(120).optional(),
      })
      .strict()
      .parse(req.body);
    const criteria = template ? criteriaTemplate(template) : null;
    if (template && !criteria) throw new HttpError(400, 'Choose a listed criteria template.');
    const actor = req.user.name;
    const created = db.transaction(() => {
      const project = createWorkspaceProject(db, body, actor, getProject);
      addSource(
        project,
        { kind: 'note', title: 'Ideal customer', content: project.description },
        actor,
      );
      if (criteria) {
        const filename = criteria.id + '.md';
        const source = addSource(
          getProject(db, project.id),
          {
            kind: 'document',
            title: 'Qualification criteria · ' + criteria.title,
            filename,
            original: Buffer.from(criteria.content, 'utf8'),
            content: criteria.content,
            mime: 'text/markdown',
          },
          actor,
        ) as { id: number };
        trainingLibrary.recordUpload({
          projectId: project.id,
          filename,
          size: Buffer.byteLength(criteria.content),
          actor,
          sourceId: source.id,
          content: criteria.content,
        });
      }
      return getProject(db, project.id);
    })();
    res.status(201).json(created);
  });
}
