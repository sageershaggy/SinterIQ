import type { Express } from 'express';
import { z } from 'zod';
import type { DailyShareSettings, DailyShareStatus } from '../shared/assign-rules';
import { calendarDayInTimeZone } from '../shared/lead-filters';
import type { User } from '../shared/types';
import { applyAssignment } from './assign';
import { listBdaPeople, openCheckCounts, pickFewestOpen } from './assign-even';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { joinedQualificationStateSql } from './lead-filters';
import { getProject } from './lead-query';
import { notifyProjectAccount } from './notifications';
import { resolveScorecardTimeZone } from './scorecard';
import { stageSql } from './stages';
import { HttpError, positiveId, text } from './validation';
import { notifyLead } from './workspace';

const settingsSchema = z.object({
  enabled: z.boolean(),
  daily_limit: z.number().int().min(1).max(1000),
  account_ids: z.array(z.number().int().positive()),
  country: text(120).default(''),
}).strict();

/** Companies someone is checking or researching right now, outside a bulk job. */
type Checking = () => number[];
const automatic: User = { id: 0, username: 'daily-share', name: 'Daily share', role: 'admin' };

function workspaceDay(db: DB, ms: number) {
  const tz = resolveScorecardTimeZone(db, undefined);
  const hour = tz.kind === 'offset'
    ? new Date(ms + tz.minutes * 60_000).getUTCHours()
    : Number(new Intl.DateTimeFormat('en', {
        hour: '2-digit', hourCycle: 'h23', timeZone: tz.zone,
      }).format(ms));
  return { day: calendarDayInTimeZone(ms, tz), zone: tz.raw, started: hour >= 8 };
}

function readShare(db: DB, id: number, day: string) {
  const row = db.prepare('SELECT * FROM daily_shares WHERE project_id=?').get(id) as
    | { enabled: number; daily_limit: number; account_ids_json: string; country: string; notified_empty: number }
    | undefined;
  const settings: DailyShareSettings = {
    enabled: Boolean(row?.enabled),
    daily_limit: row?.daily_limit ?? 100,
    account_ids: row ? JSON.parse(row.account_ids_json) : [],
    country: row?.country ?? '',
  };
  const people = listBdaPeople(db, id);
  const chosen = people.filter(p => settings.account_ids.includes(p.id));
  const today = db.prepare(`
    SELECT a.id,a.name,COUNT(*) count FROM daily_share_assignments d
    JOIN accounts a ON a.id=d.account_id
    WHERE d.project_id=? AND d.day=? GROUP BY a.id ORDER BY a.name
  `).all(id, day) as DailyShareStatus['today'];
  const total = today.reduce((n, p) => n + p.count, 0);
  return { settings, people, chosen, today, total, notified: Boolean(row?.notified_empty) };
}

// Both counts and hand-outs use the Companies filter, including older scores and human reviews.
const readySql = `
  SELECT l.id,l.score,${joinedQualificationStateSql} verdict
  FROM leads l JOIN projects p ON p.id=l.project_id
  WHERE l.project_id=@id AND p.archived_at IS NULL AND p.active_version IS NOT NULL
    AND l.archived_at IS NULL AND l.assigned_to IS NULL AND l.outreach_hold IS NULL
    AND l.status IN ('QUALIFIED','NEEDS_REVIEW')
    AND (@country='' OR trim(l.country)=@country COLLATE NOCASE)
    AND ${stageSql}='NEW'
    -- Assigning changes the company, which would throw away a check already in progress.
    AND l.id NOT IN (SELECT value FROM json_each(@checking))
    AND NOT EXISTS (SELECT 1 FROM qualification_job_items i
                    JOIN qualification_jobs j ON j.id=i.job_id AND j.status='RUNNING'
                    WHERE i.lead_id=l.id AND i.status='PENDING')
    -- Leave explicitly shared imports for their selected recipients until the run ends.
    AND l.id NOT IN (SELECT c.value FROM bulk_import_runs r, json_each(r.carry_ids) c
                     WHERE r.project_id=@id AND r.finished_at IS NULL AND json_type(r.config,'$.afterwards')='array')
    AND NOT EXISTS (SELECT 1 FROM lead_library_ledger g
                    JOIN lead_library_jobs j ON j.project_id=g.project_id AND j.id=g.job_id
                    JOIN bulk_import_runs r ON r.project_id=j.project_id AND r.id=j.bulk_run_id
                    WHERE g.project_id=l.project_id AND g.lead_id=l.id AND r.finished_at IS NULL
                      AND json_type(r.config,'$.afterwards')='array')
    AND NOT EXISTS (SELECT 1 FROM daily_share_assignments d
                    WHERE d.project_id=l.project_id AND d.lead_id=l.id)
`;
const readyFrom = `FROM (${readySql}) WHERE verdict IN ('QUALIFIED','NEEDS_REVIEW')`;

function status(db: DB, id: number, clock: () => number, archived: boolean): DailyShareStatus {
  const { day, zone, started } = workspaceDay(db, clock());
  const { settings, people, today, total } = readShare(db, id, day);
  const ready = db.prepare(`SELECT COUNT(*) FILTER (WHERE verdict='QUALIFIED') qualified,
    COUNT(*) FILTER (WHERE verdict='NEEDS_REVIEW') review ${readyFrom}`)
    .get({ id, country: settings.country, checking: '[]' }) as DailyShareStatus['ready'];
  let next: DailyShareStatus['next'] = started ? 'top_up' : 'today';
  if (total >= settings.daily_limit) next = 'tomorrow';
  if (!settings.enabled) next = 'off';
  if (archived) next = 'archived';
  return { settings, people, today, total, ready, time_zone: zone, next };
}

// Called only under BEGIN IMMEDIATE. Re-read the schedule, membership and ledger after locking.
function handOut(
  db: DB, id: number, clock: () => number, checking: Checking, manager?: User, confirmed = Infinity,
) {
  const { day, started } = workspaceDay(db, clock());
  if (!manager && !started) return 0;
  const project = db.prepare('SELECT archived_at FROM projects WHERE id=?').get(id) as
    | { archived_at: string | null }
    | undefined;
  if (!project || project.archived_at !== null) {
    if (manager && !project) throw new HttpError(404, 'Project not found.');
    if (manager) throw new HttpError(409, 'Restore this project first.');
    return 0;
  }
  const { settings, chosen, total, today, notified } = readShare(db, id, day);
  if (!settings.enabled) {
    if (manager) throw new HttpError(409, 'Turn on the daily share first.');
    return 0;
  }
  if (notified !== (chosen.length === 0)) {
    db.prepare('UPDATE daily_shares SET notified_empty=? WHERE project_id=?')
      .run(Number(!chosen.length), id);
    if (!chosen.length) {
      const admins = db.prepare("SELECT id FROM accounts WHERE role='admin' AND active=1 AND removed_at IS NULL")
        .pluck().all() as number[];
      for (const account of admins) {
        notifyProjectAccount(db, id, account, 'daily_share_empty',
          'Daily share paused. Choose an active BDA in Assignment rules.');
      }
    }
  }
  const remaining = settings.daily_limit - total;
  if (!chosen.length || remaining <= 0) return 0;
  if (remaining > confirmed) throw new HttpError(409, 'The daily share changed. Check the number and try again.');
  const ids = db.prepare(`SELECT id ${readyFrom}
    ORDER BY verdict='QUALIFIED' DESC, score DESC, id LIMIT @remaining`)
    .pluck().all({ id, country: settings.country, remaining, checking: JSON.stringify(checking()) }) as number[];
  if (!ids.length) return 0;

  // Balance the whole day across top-ups. Open workload breaks ties within each round.
  const counts = new Map(today.map(p => [p.id, p.count]));
  const loads = openCheckCounts(db, id);
  const groups = new Map<number, number[]>();
  for (const lead of ids) {
    const min = Math.min(...chosen.map(p => counts.get(p.id) ?? 0));
    const tied = chosen.filter(p => (counts.get(p.id) ?? 0) === min);
    const owner = pickFewestOpen(tied, loads)!.id;
    counts.set(owner, min + 1);
    loads.set(owner, (loads.get(owner) ?? 0) + 1);
    if (!groups.has(owner)) groups.set(owner, []);
    groups.get(owner)!.push(lead);
  }

  const actor = manager ?? automatic;
  const target = getProject(db, id, actor);
  const record = db.prepare(`INSERT INTO daily_share_assignments
    (project_id,day,lead_id,account_id) VALUES (?,?,?,?)`);
  for (const [account, leads] of groups) {
    const { count } = applyAssignment(db, target, leads, account, actor, {
      requireAll: true, skipNotice: true, skipAudit: true,
    });
    for (const lead of leads) record.run(id, day, lead, account);
    notifyLead(db, id, leads[0], 'assignment',
      count === 1 ? '1 company was assigned to you.' : `${count} companies were assigned to you.`, account);
  }
  audit(db, id, actor.name, 'leads.assigned',
    `Daily share assigned ${ids.length} companies across ${groups.size} BDAs on ${day}.`);
  return ids.length;
}

export function runDailyShares(db: DB, clock: () => number, checking: Checking = () => []) {
  const projects = db.prepare(`SELECT s.project_id FROM daily_shares s
    JOIN projects p ON p.id=s.project_id WHERE s.enabled=1 AND p.archived_at IS NULL`)
    .pluck().all() as number[];
  // A failed project must not prevent other projects from receiving their shares.
  let failure: unknown;
  for (const id of projects) {
    try {
      db.transaction(() => handOut(db, id, clock, checking)).immediate();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

export function installDailyShare(app: Express, db: DB, clock: () => number, checking: Checking) {
  const path = '/api/projects/:projectId/assignment-rules/daily-share';
  app.get(path, adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(status(db, project.id, clock, Boolean(project.archived_at)));
  });
  app.put(path, adminOnly, (req, res) => {
    const id = positiveId(req.params.projectId);
    const input = settingsSchema.parse(req.body);
    const ids = [...new Set(input.account_ids)];
    db.transaction(() => {
      const project = getProject(db, id, req.user);
      if (project.archived_at) throw new HttpError(409, 'Restore this project first.');
      const valid = new Set(listBdaPeople(db, id).map(p => p.id));
      if ((input.enabled && !ids.length) || ids.some(account => !valid.has(account)))
        throw new HttpError(400, 'Choose active BDAs in this project.');
      db.prepare(`INSERT INTO daily_shares(project_id,enabled,daily_limit,account_ids_json,country)
        VALUES (?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET enabled=excluded.enabled,
        daily_limit=excluded.daily_limit,account_ids_json=excluded.account_ids_json,
        country=excluded.country,notified_empty=0`)
        .run(id, Number(input.enabled), input.daily_limit, JSON.stringify(ids), input.country);
      audit(db, id, req.user.name, 'daily_share.saved',
        `Daily share ${input.enabled ? 'on' : 'off'}, ${input.daily_limit} per day, ${ids.length} BDAs, ${input.country ? 'one country' : 'all countries'}.`);
    }).immediate();
    res.json(status(db, id, clock, false));
  });
  app.post(path + '/run', adminOnly, (req, res) => {
    const id = positiveId(req.params.projectId);
    const { up_to } = z.object({ confirm: z.literal(true), up_to: z.number().int().min(0).max(1000) }).strict().parse(req.body);
    const assigned = db.transaction(() => handOut(db, id, clock, checking, req.user, up_to)).immediate();
    res.json({ assigned, ...status(db, id, clock, false) });
  });
}
