import type { Express } from 'express';
import { z } from 'zod';
import { VIEW_AS_READ_ONLY_ERROR } from '../shared/view-as';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { HttpError, positiveId, requiredText } from './validation';

export const DEFAULT_VIDEO_RULES = `# A short company video

Keep to the video length set by your Manager.
Choose one problem, one service and one demo.
Keep the same example throughout the video.

## Voice

Speak directly to the viewer. Say "you".
Use plain words and short sentences that sound natural aloud.
The narrator is an AI voice. Never claim to be a person.

## Scenes in order

### 1. Their moment
Open with a familiar task the viewer is trying to finish.
Describe one difficulty supported by the facts.
Avoid criticism of the prospect or their team.

### 2. Who we are
Introduce the brand in one sentence.
Explain how the service helps with that task.

### 3. The service at work
Show a single demo from the viewer's point of view.
Describe what they do and what happens next.

### 4. The hard case
Show where the example needs human judgment.
Explain how the hard case goes to a person.

### 5. What they receive and the call
Name the useful result the viewer takes away.
Connect it to the task from the opening.
Invite them to a short call with one simple question.

## Keep it accurate

Use only the supplied facts for claims about the service.
Leave out prices, guarantees and client names.`;

export function installVideoRulesSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version > 0),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('EDITED','UPLOADED','RESTORED','CLEARED')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(project_id, version)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS video_rules_workspace_version
      ON video_rules(version) WHERE project_id IS NULL;
  `);
}

type RuleVersion = {
  id: number;
  project_id: number | null;
  version: number;
  title: string;
  body: string;
  source: 'EDITED' | 'UPLOADED' | 'RESTORED' | 'CLEARED';
  created_by: string;
  created_at: string;
};

export function activeVideoRules(db: DB, projectId: number | null) {
  const latest = db.prepare(
    'SELECT id,version,title,body,source FROM video_rules WHERE project_id IS ? ORDER BY version DESC LIMIT 1',
  );
  for (const scopeId of projectId === null ? [null] : [projectId, null]) {
    const row = latest.get(scopeId) as
      Pick<RuleVersion, 'id' | 'version' | 'title' | 'body' | 'source'> | undefined;
    if (row && row.source !== 'CLEARED') {
      const { id, version, title, body } = row;
      return {
        scope: scopeId === null ? 'workspace' : 'project',
        id,
        version,
        title,
        body,
      } as const;
    }
  }
  return {
    scope: 'default',
    id: null,
    version: 0,
    title: 'Company video',
    body: DEFAULT_VIDEO_RULES,
  } as const;
}

const base = z.object({ base_version: z.number().int().nonnegative() }).strict();
const scoped = base.extend({ project_id: z.number().int().positive().nullish() });
const edit = scoped.extend({
  title: requiredText(120).regex(/^[^\p{Cc}]*$/u),
  body: z
    .string()
    .transform((value) => value.replace(/\r\n/g, '\n'))
    .pipe(
      z
        .string()
        .regex(/^[\P{Cc}\t\n]*$/u, 'Remove control characters from the rules.')
        .trim()
        .min(1)
        .max(40_000),
    ),
  source: z.enum(['EDITED', 'UPLOADED']),
});

function checkProject(db: DB, projectId: number | null) {
  if (projectId === null) return;
  const project = db.prepare('SELECT archived_at FROM projects WHERE id=?').get(projectId) as
    { archived_at: string | null } | undefined;
  if (!project) throw new HttpError(404, 'Project not found.');
  if (project.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
}

function readVersion(db: DB, id: number) {
  // Only Managers can resolve a version URL. Its stored scope also determines the restore target.
  const row = db
    .prepare(
      `SELECT r.* FROM video_rules r LEFT JOIN projects p ON p.id=r.project_id
     WHERE r.id=? AND r.project_id IS p.id`,
    )
    .get(id) as RuleVersion | undefined;
  if (!row) throw new HttpError(404, 'Video rules version not found.');
  checkProject(db, row.project_id);
  return row;
}

function listRules(db: DB, projectId: number | null) {
  const history = db
    .prepare(
      `SELECT id,project_id,version,title,source,created_by,created_at
     FROM video_rules WHERE project_id IS ? ORDER BY version DESC`,
    )
    .all(projectId) as Omit<RuleVersion, 'body'>[];
  // A cleared scope has its own version even when the active document comes from elsewhere.
  return {
    current: activeVideoRules(db, projectId),
    base_version: history[0]?.version ?? 0,
    history,
  };
}

export function installVideoRules(app: Express, db: DB) {
  const root = '/api/video-rules';
  app.use(root, adminOnly, (req, res, next) => {
    if (req.viewAs) throw new HttpError(403, VIEW_AS_READ_ONLY_ERROR);
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get(root, (req, res) => {
    const raw = req.query.project_id;
    const projectId = raw === undefined || raw === '' ? null : positiveId(raw);
    checkProject(db, projectId);
    res.json(listRules(db, projectId));
  });
  app.get(root + '/:id', (req, res) => {
    res.json(readVersion(db, positiveId(req.params.id)));
  });

  const append = db.transaction(
    (
      projectId: number | null,
      baseVersion: number,
      actor: string,
      rules: Pick<RuleVersion, 'source' | 'title' | 'body'>,
    ) => {
      checkProject(db, projectId);
      const version = db
        .prepare('SELECT COALESCE(MAX(version),0) FROM video_rules WHERE project_id IS ?')
        .pluck()
        .get(projectId);
      if (version !== baseVersion)
        throw new HttpError(409, 'These video rules changed. Refresh and try again.');
      db.prepare(
        `INSERT INTO video_rules(project_id,version,title,body,source,created_by,created_at)
       VALUES(?,?,?,?,?,?,?)`,
      ).run(projectId, version + 1, rules.title, rules.body, rules.source, actor, now());
      audit(
        db,
        projectId,
        actor,
        'video_rules.' + rules.source.toLowerCase(),
        'Version ' + (version + 1),
      );
      return listRules(db, projectId);
    },
  );

  app.put(root, (req, res) => {
    const input = edit.parse(req.body);
    res.json(append.immediate(input.project_id ?? null, input.base_version, req.user.name, input));
  });
  app.post(root + '/:id/restore', (req, res) => {
    const { base_version } = base.parse(req.body);
    const old = readVersion(db, positiveId(req.params.id));
    res.json(
      append.immediate(old.project_id, base_version, req.user.name, {
        source: old.source === 'CLEARED' ? 'CLEARED' : 'RESTORED',
        title: old.title,
        body: old.body,
      }),
    );
  });
  app.delete(root, (req, res) => {
    const { project_id, base_version } = scoped.parse(req.body);
    res.json(
      append.immediate(project_id ?? null, base_version, req.user.name, {
        source: 'CLEARED',
        title: 'Use inherited rules',
        body: '',
      }),
    );
  });
}
