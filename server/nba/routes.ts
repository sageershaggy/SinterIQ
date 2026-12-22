import type { Express, Request } from 'express';
import { z } from 'zod';
import type { NbaRecord } from '../../shared/nba';
import type { DB } from '../database';
import { canReach, getProject } from '../lead-query';
import { HttpError, positiveId } from '../validation';
import { candidatesFor } from './candidates';
import { dismiss, readRanking } from './rank';
import { readDailyLimit, saveDailyLimit, usedToday } from './queue';
import { adminOnly } from '../auth';
import { audit } from '../database';
import type { Role } from '../../shared/roles';

const recordQuery = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['company', 'sales_lead']), id: z.coerce.number().int().positive() }),
  z.object({ type: z.literal('page'), view: z.literal('today') }),
]);
const settingsBody = z.object({ daily_limit: z.number().int().min(0).max(5000) }).strict();
const dismissBody = z
  .object({
    type: z.enum(['company', 'sales_lead', 'page']),
    id: z.number().int().positive().optional(),
    view: z.literal('today').optional(),
    candidate_id: z.string().regex(/^[a-z_]{1,40}$/),
  })
  .strict();

// The person whose day is shown: in View as, the viewed person; their project access too.
function access(db: DB, req: Request) {
  const project = getProject(db, positiveId(req.params.projectId), req.user);
  if (req.viewAs && !canReach(db, req.viewAs, project.id))
    throw new HttpError(404, 'Project not found.');
  if (project.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
  return { project, viewer: req.viewAs ?? req.user };
}

function parseRecord(input: unknown): NbaRecord {
  const parsed = recordQuery.safeParse(input);
  if (!parsed.success) throw new HttpError(400, 'Choose a company, Sales lead or the Today page.');
  return parsed.data.type === 'page'
    ? { type: 'page', view: 'today' }
    : { type: parsed.data.type, id: parsed.data.id };
}

/**
 * Next best action box. Rules decide what is offered, for the viewer, on every read; a saved
 * AI order only reorders those. Never an engine tool (catalogue: forbidden).
 */
export function installNba(
  app: Express,
  deps: {
    db: DB;
    clock: () => number;
    /** True while the project could still be ranked (route and daily budget left). */
    eligible?: (projectId: number) => boolean;
    /** True when Assistant chat is ready for this person on this project. */
    chat?: (projectId: number, user: { id: number; role: Role }) => boolean;
  },
) {
  const { db, clock } = deps;
  app.get('/api/projects/:projectId/nba', (req, res) => {
    const { project, viewer } = access(db, req);
    const record = parseRecord(req.query);
    const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    const now = clock();
    const reading = readRanking(db, project, viewer, record, now, {
      zone: tz,
      viewing: !!req.viewAs,
      eligible: deps.eligible?.(project.id) ?? false,
      chat: !req.viewAs && (deps.chat?.(project.id, req.user) ?? false),
    });
    // A Manager who opens a company is ranked for it on its next change (seven days).
    if (record.type !== 'page' && req.user.role === 'admin' && !req.viewAs)
      db.prepare(
        `INSERT INTO nba_views(project_id,account_id,record_id,viewed_at) VALUES(?,?,?,?)
         ON CONFLICT(project_id,account_id,record_id) DO UPDATE SET viewed_at=excluded.viewed_at`,
      ).run(project.id, req.user.id, record.id, new Date(now).toISOString());
    res.set('Cache-Control', 'no-store').json(reading);
  });

  // Manager-only: this project's daily ranking allowance. 0 means rules only.
  app.get('/api/projects/:projectId/nba/settings', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const day = new Date(clock()).toISOString().slice(0, 10);
    res.set('Cache-Control', 'no-store').json({
      daily_limit: readDailyLimit(db, project.id),
      used_today: usedToday(db, project.id, day),
    });
  });
  app.put('/api/projects/:projectId/nba/settings', adminOnly, (req, res) => {
    const { project } = access(db, req);
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Choose a daily limit from 0 to 5000.');
    saveDailyLimit(db, project.id, parsed.data.daily_limit);
    audit(
      db,
      project.id,
      req.user.name,
      'nba.daily_limit',
      'Next action daily limit ' + parsed.data.daily_limit,
      req.user.id,
    );
    const day = new Date(clock()).toISOString().slice(0, 10);
    res.json({ daily_limit: parsed.data.daily_limit, used_today: usedToday(db, project.id, day) });
  });

  app.post('/api/projects/:projectId/nba/dismiss', (req, res) => {
    const { project, viewer } = access(db, req);
    const parsed = dismissBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Choose a suggestion to hide.');
    const { candidate_id, ...rest } = parsed.data;
    const record = parseRecord(rest);
    const now = clock();
    // Same access as a read: the record must be one this person can open now.
    candidatesFor(db, project, viewer, record, now);
    dismiss(db, project.id, viewer, record, candidate_id, now);
    res.json({ ok: true });
  });
}
