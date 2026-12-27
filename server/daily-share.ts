import { checkedCandidates, companyCheckedSql } from './company-check';
import type { Express } from 'express';
import { z } from 'zod';
import type {
  DailySharePercent,
  DailyShareSettings,
  DailyShareStatus,
} from '../shared/assign-rules';
import { storedCompanyFilterSchema, storedFilterInput } from '../shared/company-filter';
import { calendarDayInTimeZone } from '../shared/lead-filters';
import type { User } from '../shared/types';
import { applyAssignment } from './assign';
import { listBdaPeople, openCheckCounts } from './assign-even';
import { adminOnly } from './auth';
import { assertFilterLinks, storedFilterSql } from './company-filter';
import { splitDay } from './daily-share-split';
import { audit, type DB } from './database';
import { joinedQualificationStateSql } from './lead-filters';
import { projectForWork } from './lead-query';
import { notifyProjectAccount } from './notifications';
import { resolveScorecardTimeZone } from './scorecard';
import { stageSql } from './stage-sql';
import { HttpError, positiveId, text } from './validation';
import { notifyLead } from './workspace';

const settingsSchema = z.object({
  enabled: z.boolean(),
  daily_limit: z.number().int().min(1).max(1000),
  account_ids: z.array(z.number().int().positive()),
  country: text(120).default(''),
  percentages: z.array(z.strictObject({
    account_id: z.number().int().positive(),
    percent: z.number().int().min(1, 'Give each person at least 1%.').max(100),
  })).optional(),
  filter: storedFilterInput.optional(),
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
    | {
        enabled: number; daily_limit: number; account_ids_json: string; country: string;
        notified_empty: number; percentages_json: string | null; filter_json: string | null;
      }
    | undefined;
  const settings: DailyShareSettings = {
    enabled: Boolean(row?.enabled),
    daily_limit: row?.daily_limit ?? 100,
    account_ids: row ? JSON.parse(row.account_ids_json) : [],
    country: row?.country ?? '',
    percentages: row?.percentages_json ? JSON.parse(row.percentages_json) : [],
    filter: row?.filter_json ? JSON.parse(row.filter_json) : null,
  };
  const people = listBdaPeople(db, id);
  // Only people who can work count, so someone who left gives their part to the others in proportion.
  const percent = new Map(settings.percentages.map(p => [p.account_id, p.percent]));
  const chosen = people
    .filter(p => settings.account_ids.includes(p.id))
    .map(p => ({ ...p, weight: percent.get(p.id) ?? 1 }));
  const today = db.prepare(`
    SELECT a.id,a.name,COUNT(*) count FROM daily_share_assignments d
    JOIN accounts a ON a.id=d.account_id
    WHERE d.project_id=? AND d.day=? GROUP BY a.id ORDER BY a.name
  `).all(id, day) as DailyShareStatus['today'];
  const total = today.reduce((n, p) => n + p.count, 0);
  return { settings, people, chosen, today, total, notified: Boolean(row?.notified_empty) };
}

// Both counts and hand-outs use the Companies filter, including older scores and human reviews.
const readySql = (filter: string) => `
  SELECT l.id,l.score,${joinedQualificationStateSql} verdict
  FROM leads l JOIN projects p ON p.id=l.project_id
  WHERE l.project_id=@id AND p.archived_at IS NULL AND p.active_version IS NOT NULL
    AND l.archived_at IS NULL AND l.assigned_to IS NULL AND l.outreach_hold IS NULL
    AND l.status IN ('QUALIFIED','NEEDS_REVIEW')
    AND (@country='' OR trim(l.country)=@country COLLATE NOCASE)
    AND ${checkedCandidates('@id')} AND ${companyCheckedSql}
    AND ${filter}
    AND l.outreach_status='NOT_CONTACTED'
    AND ${stageSql} IN ('NEW','ASSIGNED')
    AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.project_id=l.project_id
                    AND d.lead_id=l.id AND d.status IN ('SENT','SENDING','UNKNOWN'))
    AND NOT EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=l.project_id
                    AND m.lead_id=l.id AND m.status='SENT')
    AND NOT EXISTS (SELECT 1 FROM scheduled_emails s WHERE s.project_id=l.project_id
                    AND s.lead_id=l.id AND s.status IN ('SCHEDULED','SENDING','SENT'))
    AND NOT EXISTS (SELECT 1 FROM call_logs c WHERE c.project_id=l.project_id AND c.lead_id=l.id)
    AND NOT EXISTS (SELECT 1 FROM incoming_messages r WHERE r.project_id=l.project_id AND r.lead_id=l.id)
    AND NOT EXISTS (SELECT 1 FROM outreach_events e WHERE e.project_id=l.project_id AND e.lead_id=l.id)
    -- Assigning changes the company, which would throw away a check already in progress.
    AND l.id NOT IN (SELECT value FROM json_each(@checking))
    AND NOT EXISTS (SELECT 1 FROM qualification_job_items i
                    JOIN qualification_jobs j ON j.id=i.job_id AND j.project_id=i.project_id AND j.status='RUNNING'
                    WHERE i.project_id=l.project_id AND i.lead_id=l.id AND i.status='PENDING')
    -- Leave explicitly shared imports for their selected recipients until the run ends.
    AND l.id NOT IN (SELECT c.value FROM bulk_import_runs r, json_each(r.carry_ids) c
                     WHERE r.project_id=@id AND r.finished_at IS NULL AND json_type(r.config,'$.afterwards')='array')
    -- Start from the open runs. Looking each company up in the ledger stopped the app for 40 seconds.
    AND l.id NOT IN (SELECT g.lead_id FROM bulk_import_runs r
                     CROSS JOIN lead_library_jobs j ON j.project_id=r.project_id AND j.bulk_run_id=r.id
                     CROSS JOIN lead_library_ledger g ON g.project_id=j.project_id AND g.job_id=j.id
                     WHERE r.project_id=@id AND r.finished_at IS NULL AND g.lead_id IS NOT NULL
                       AND json_type(r.config,'$.afterwards')='array')
    AND NOT EXISTS (SELECT 1 FROM daily_share_assignments d
                    WHERE d.project_id=l.project_id AND d.lead_id=l.id)
`;
function readyFrom(db: DB, id: number, settings: DailyShareSettings, ms: number) {
  const params: (string | number)[] = [];
  const filter = settings.filter === null ? '1' : storedFilterSql(
    projectForWork(db, id), settings.filter, params,
    { nowMs: ms, tz: resolveScorecardTimeZone(db, undefined) },
  );
  return {
    from: `FROM (${readySql(filter)}) WHERE verdict IN ('QUALIFIED','NEEDS_REVIEW')`,
    params,
  };
}

function status(db: DB, id: number, clock: () => number, checking: Checking, archived: boolean): DailyShareStatus {
  const ms = clock();
  const { day, zone, started } = workspaceDay(db, ms);
  const { settings, people, today, total } = readShare(db, id, day);
  const { from, params } = readyFrom(db, id, settings, ms);
  const ready = db.prepare(`SELECT COUNT(*) FILTER (WHERE verdict='QUALIFIED') qualified,
    COUNT(*) FILTER (WHERE verdict='NEEDS_REVIEW') review ${from}`)
    .get(...params, { id, country: settings.country, checking: JSON.stringify(checking()) }) as DailyShareStatus['ready'];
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
  const ms = clock();
  const { day, started } = workspaceDay(db, ms);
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
  if (manager && settings.filter && !storedCompanyFilterSchema.safeParse(settings.filter).success)
    throw new HttpError(409, 'The daily share filter can no longer be read. Set it again and save.');
  const remaining = settings.daily_limit - total;
  if (!chosen.length || remaining <= 0) return 0;
  if (remaining > confirmed) throw new HttpError(409, 'The daily share changed. Check the number and try again.');
  const { from, params } = readyFrom(db, id, settings, ms);
  const ids = db.prepare(`SELECT id ${from}
    ORDER BY verdict='QUALIFIED' DESC, score DESC, id LIMIT @remaining`)
    .pluck().all(...params, { id, country: settings.country, remaining, checking: JSON.stringify(checking()) }) as number[];
  if (!ids.length) return 0;

  // The whole day follows the split across top-ups. Open workload breaks ties.
  const owners = splitDay(
    chosen, new Map(today.map(p => [p.id, p.count])), ids.length, remaining, openCheckCounts(db, id),
  );
  const groups = new Map<number, number[]>();
  for (const [index, owner] of owners.entries()) {
    if (!groups.has(owner)) groups.set(owner, []);
    groups.get(owner)!.push(ids[index]);
  }

  const actor = manager ?? automatic;
  const target = projectForWork(db, id, actor);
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

function checkPercentages(percentages: DailySharePercent[], ids: number[]) {
  if (!percentages.length) return;
  const people = new Set(percentages.map(p => p.account_id));
  if (people.size !== percentages.length || people.size !== ids.length || ids.some(id => !people.has(id)))
    throw new HttpError(400, 'Give each chosen person one percentage.');
  const total = percentages.reduce((sum, p) => sum + p.percent, 0);
  if (total !== 100) throw new HttpError(400, `The percentages add up to ${total}. Make them total 100.`);
}

export function installDailyShare(app: Express, db: DB, clock: () => number, checking: Checking) {
  const path = '/api/projects/:projectId/assignment-rules/daily-share';
  app.get(path, adminOnly, (req, res) => {
    const project = projectForWork(db, positiveId(req.params.projectId), req.user);
    res.json(status(db, project.id, clock, checking, Boolean(project.archived_at)));
  });
  app.put(path, adminOnly, (req, res) => {
    const id = positiveId(req.params.projectId);
    const input = settingsSchema.parse(req.body);
    const ids = [...new Set(input.account_ids)];
    db.transaction(() => {
      const project = projectForWork(db, id, req.user);
      if (project.archived_at) throw new HttpError(409, 'Restore this project first.');
      const valid = new Set(listBdaPeople(db, id).map(p => p.id));
      if ((input.enabled && !ids.length) || ids.some(account => !valid.has(account)))
        throw new HttpError(400, 'Choose active BDAs in this project.');
      // A page opened before these settings existed does not send them, so what is saved stays.
      const saved = readShare(db, id, '').settings;
      const kept = saved.percentages.map(p => p.account_id);
      const samePeople = kept.length === ids.length && ids.every(account => kept.includes(account));
      const percentages = input.percentages ?? (samePeople ? saved.percentages : []);
      const filter = input.filter === undefined ? saved.filter : input.filter;
      checkPercentages(percentages, ids);
      if (input.filter) assertFilterLinks(db, id, input.filter);
      db.prepare(`INSERT INTO daily_shares(project_id,enabled,daily_limit,account_ids_json,country,percentages_json,filter_json)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET enabled=excluded.enabled,
        daily_limit=excluded.daily_limit,account_ids_json=excluded.account_ids_json,
        country=excluded.country,percentages_json=excluded.percentages_json,
        filter_json=excluded.filter_json,notified_empty=0`)
        .run(id, Number(input.enabled), input.daily_limit, JSON.stringify(ids), input.country,
          percentages.length ? JSON.stringify(percentages) : null,
          filter && JSON.stringify(filter));
      audit(db, id, req.user.name, 'daily_share.saved',
        `Daily share ${input.enabled ? 'on' : 'off'}, ${input.daily_limit} per day, ${ids.length} BDAs, ${percentages.length ? 'split by percentage' : 'even split'}, ${input.country ? 'one country' : 'all countries'}${filter ? ', filtered' : ''}.`);
    }).immediate();
    res.json(status(db, id, clock, checking, false));
  });
  app.post(path + '/run', adminOnly, (req, res) => {
    const id = positiveId(req.params.projectId);
    const { up_to } = z.object({ confirm: z.literal(true), up_to: z.number().int().min(0).max(1000) }).strict().parse(req.body);
    const assigned = db.transaction(() => handOut(db, id, clock, checking, req.user, up_to)).immediate();
    res.json({ assigned, ...status(db, id, clock, checking, false) });
  });
}
