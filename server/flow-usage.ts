import type { Express } from 'express';
import { z } from 'zod';
import { isFlow, type ShotId } from '../shared/flow-kit';
import type {
  FlowCounts,
  FlowPlan,
  FlowRemaining,
  FlowUsageReport,
  FlowUsageRow,
} from '../shared/flow-usage';
import { wallClockPartsInZone, zonedWallClockToUtcMs } from '../shared/sales';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { HttpError } from './validation';

const units = z.number().int().positive().max(1_000_000_000);
const planSchema = z.strictObject({
  monthly_credits: units.nullable(),
  s1_credits: units.nullable(),
  s4_credits: units.nullable(),
  renewal_day: z.number().int().min(1).max(31),
  daily_requests: units.nullable(),
  reset_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
const defaults: FlowPlan = {
  monthly_credits: null,
  s1_credits: null,
  s4_credits: null,
  renewal_day: 1,
  daily_requests: null,
  reset_time: '00:00',
};

function savedPlan(db: DB): FlowPlan | undefined {
  const raw = db.prepare("SELECT value FROM settings WHERE key='flow_usage'").pluck().get() as
    string | undefined;
  if (!raw) return;
  // An unreadable limit must never prevent a take from being uploaded.
  try {
    return planSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

export function saveFlowPlan(db: DB, input: unknown, actor: string) {
  const plan = planSchema.parse(input);
  db.transaction(() => {
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('flow_usage',?)").run(
      JSON.stringify(plan),
    );
    // Price historical takes once. Later plan changes only affect new uploads.
    db.prepare(
      `UPDATE flow_usage_events SET credits=CASE shot WHEN 's1' THEN ? WHEN 's4' THEN ? ELSE 0 END
      WHERE credits IS NULL`,
    ).run(plan.s1_credits, plan.s4_credits);
    audit(db, null, actor, 'flow_usage.updated', 'Updated Flow kit limits and credit rates');
  }).immediate();
}

export function recordFlowTake(
  db: DB,
  project: number,
  lead: number,
  account: number,
  shot: ShotId,
) {
  const plan = savedPlan(db);
  const credits = isFlow(shot) ? (shot === 's1' ? plan?.s1_credits : plan?.s4_credits) : 0;
  db.prepare(
    `INSERT INTO flow_usage_events(project_id,lead_id,account_id,shot,credits,created_at)
    VALUES(?,?,?,?,?,?)`,
  ).run(project, lead, account, shot, credits ?? null, now());
}

const dubai = 'Asia/Dubai';
const pacific = 'America/Los_Angeles';
const iso = (ms: number) => new Date(ms).toISOString();

export function flowPeriods(plan: FlowPlan, at: number) {
  const { year, month, day } = wallClockPartsInZone(at, dubai);
  // Clamp each month independently so a February renewal doesn't move March's.
  function renewal(offset: number) {
    const m = month + offset;
    const d = Math.min(plan.renewal_day, new Date(Date.UTC(year, m, 0)).getUTCDate());
    return Date.UTC(year, m - 1, d);
  }
  const today = Date.UTC(year, month - 1, day);
  const offset = today < renewal(0) ? -1 : 0;
  const start = new Date(renewal(offset));
  const next = renewal(offset + 1);
  const voice = wallClockPartsInZone(at, pacific);
  const [hour, minute] = plan.reset_time.split(':').map(Number);
  function reset(d: number) {
    const ms = zonedWallClockToUtcMs(voice.year, voice.month, d, hour, minute, pacific);
    // A skipped spring hour moves forward by the gap. In autumn the helper
    // chooses the first occurrence, so a repeated hour never resets twice.
    return wallClockPartsInZone(ms, pacific).hour < hour ? ms + 3_600_000 : ms;
  }
  const boundary = reset(voice.day);
  const voiceDay = at >= boundary ? voice.day : voice.day - 1;
  return {
    period_start: start.toISOString().slice(0, 10),
    renewal: iso(next).slice(0, 10),
    days_left: (next - today) / 86_400_000,
    monthStart: iso(zonedWallClockToUtcMs(year, month + offset, start.getUTCDate(), 0, 0, dubai)),
    voiceStart: iso(reset(voiceDay)),
    next_voice_reset: iso(reset(voiceDay + 1)),
  };
}

function remaining(used: number, limit: number | null) {
  return {
    left: limit === null ? null : Math.max(0, limit - used),
    warning: limit !== null && used >= limit * 0.8,
  };
}

function balances(totals: FlowCounts, plan: FlowPlan): FlowRemaining {
  return {
    flow:
      totals.credits === null
        ? { left: null, warning: false, clips: totals.clips }
        : remaining(totals.credits, plan.monthly_credits),
    voice: remaining(totals.voice_today, plan.daily_requests),
  };
}

// The voice day may begin before the Flow month. Count both windows independently.
const counts = `
  count(*) FILTER (WHERE e.created_at >= @month AND e.shot IN ('s1','s4')) clips,
  CASE WHEN @priced THEN
    coalesce(sum(e.credits) FILTER (WHERE e.created_at >= @month AND e.shot IN ('s1','s4')),0)
  END credits,
  count(*) FILTER (WHERE e.created_at >= @month AND e.shot IN ('s3','s5')) voice_period,
  count(*) FILTER (WHERE e.created_at >= @day AND e.shot IN ('s3','s5')) voice_today`;
const windowSql = 'WHERE e.created_at BETWEEN min(@month,@day) AND @at';

function usage(db: DB, at: number) {
  const plan = savedPlan(db) ?? defaults;
  const { monthStart, voiceStart, ...dates } = flowPeriods(plan, at);
  const params = {
    month: monthStart,
    day: voiceStart,
    at: iso(at),
    priced: Number(plan.s1_credits !== null && plan.s4_credits !== null),
  };
  const totals = db
    .prepare(`SELECT ${counts} FROM flow_usage_events e ${windowSql}`)
    .get(params) as FlowCounts;
  return {
    params,
    summary: { plan, ...dates, totals, remaining: balances(totals, plan) },
  };
}

export function flowRemaining(db: DB) {
  return usage(db, Date.now()).summary.remaining;
}

export function flowReport(db: DB, at = Date.now()): FlowUsageReport {
  const { params, summary } = usage(db, at);
  const kits = db
    .prepare(
      `SELECT coalesce(e.project_id || '/' || e.lead_id,'removed') key,
    coalesce(p.name || ' · ' || l.name, 'Removed kits') label, ${counts}
    FROM flow_usage_events e LEFT JOIN projects p ON p.id=e.project_id
    LEFT JOIN leads l ON l.project_id=e.project_id AND l.id=e.lead_id
    ${windowSql} GROUP BY key HAVING clips+voice_period+voice_today>0 ORDER BY credits DESC,clips DESC,label`,
    )
    .all(params) as FlowUsageRow[];
  const people = db
    .prepare(
      `SELECT coalesce(cast(e.account_id AS TEXT),'unknown') key,
    coalesce(a.name,'Unknown uploader') label, ${counts}
    FROM flow_usage_events e LEFT JOIN accounts a ON a.id=e.account_id
    ${windowSql} GROUP BY key HAVING clips+voice_period+voice_today>0 ORDER BY credits DESC,clips DESC,label`,
    )
    .all(params) as FlowUsageRow[];
  return { ...summary, kits, people };
}

export function installFlowUsage(app: Express, db: DB) {
  const path = '/api/settings/flow-usage';
  app.get(path, adminOnly, (req, res) => {
    if (req.viewAs) throw new HttpError(403, 'Manager access required.');
    res.set('Cache-Control', 'no-store').json(flowReport(db));
  });
  app.put(path, adminOnly, (req, res) => {
    saveFlowPlan(db, req.body, req.user.name);
    res.set('Cache-Control', 'no-store').json(flowReport(db));
  });
}
