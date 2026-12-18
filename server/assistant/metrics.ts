import {
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
  parseTimeZone,
  UTC_TIME_ZONE,
} from '../../shared/lead-filters';
import { stages, type Stage } from '../../shared/stages';
import type { DB } from '../database';
import { revenueBetween } from '../revenue';
import { computeScorecard } from '../scorecard';
import { stageSql } from '../stages';
import { safeText, textMask } from './projections';
import type { ToolContext } from './tools';

const day = 86400000;

// Whole words only: Ann is not typed in Annette.
export function typed(text: string, name: string) {
  const words = (value: string) =>
    ' ' + (value.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(' ') + ' ';
  return words(name).trim() !== '' && words(text).includes(words(name));
}

// The latest move into the stage starts the clock. Edits to unrelated fields do not restart it.
export function stalledOffers(db: DB, project: number, now: number, limit: number) {
  return db
    .prepare(
      `SELECT l.id AS lead_id,l.name,s.to_status AS stage,count(*) OVER () AS count
    FROM leads l JOIN lead_status_events s ON s.project_id=l.project_id AND s.lead_id=l.id
    AND s.id=(SELECT MAX(e.id) FROM lead_status_events e WHERE e.project_id=l.project_id AND e.lead_id=l.id)
    WHERE l.project_id=@project AND l.archived_at IS NULL AND s.to_status IN ('CALL_BOOKED','PROPOSAL')
    AND julianday(s.created_at)<=julianday(@cut)
    AND NOT EXISTS (SELECT 1 FROM call_logs c WHERE c.project_id=l.project_id AND c.lead_id=l.id
      AND julianday(c.created_at)>julianday(@cut))
    AND NOT EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=l.project_id AND m.lead_id=l.id
      AND m.status='SENT' AND julianday(m.created_at)>julianday(@cut))
    AND NOT EXISTS (SELECT 1 FROM incoming_messages i WHERE i.project_id=l.project_id AND i.lead_id=l.id
      AND julianday(i.received_at)>julianday(@cut))
    AND NOT EXISTS (SELECT 1 FROM lead_comments c WHERE c.project_id=l.project_id AND c.lead_id=l.id
      AND julianday(coalesce(c.updated_at,c.created_at))>julianday(@cut))
    ORDER BY s.created_at,l.id LIMIT @limit`,
    )
    .all({ project, cut: new Date(now - 7 * day).toISOString(), limit }) as {
    lead_id: number;
    name: string;
    stage: Stage;
    count: number;
  }[];
}

const dimensions = {
  brand: 'b.name',
  channel: "NULLIF(trim(l.channel),'') COLLATE NOCASE",
  lane: "NULLIF(trim(l.lane),'') COLLATE NOCASE",
  industry: "NULLIF(trim(l.industry),'') COLLATE NOCASE",
  owner: 'l.assigned_to',
};
export function pipeline(ctx: ToolContext, by?: keyof typeof dimensions) {
  const { db, project, user } = ctx;
  const active = 'l.project_id=? AND l.archived_at IS NULL';
  const counts = Object.fromEntries(stages.map((stage) => [stage, 0]));
  for (const row of db
    .prepare(`SELECT ${stageSql} stage,count(*) n FROM leads l WHERE ${active} GROUP BY stage`)
    .all(project.id) as { stage: Stage; n: number }[])
    counts[row.stage] = row.n;

  const groups: { label: string; stages: Record<string, number> }[] = [];
  if (by) {
    const owner = by === 'owner';
    const sales = owner && user.role === 'sales';
    const key = sales ? 'h.owner_id' : dimensions[by];
    const rows = db
      .prepare(
        `WITH grouped AS (
      SELECT ${key} AS bucket,${stageSql} stage,count(*) n FROM leads l
      ${sales ? 'LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id' : ''}
      ${by === 'brand' ? 'LEFT JOIN brands b ON b.id=l.brand_id' : ''}
      WHERE ${active} GROUP BY bucket,stage)
      SELECT bucket,json_group_object(stage,n) AS totals
      FROM grouped GROUP BY bucket ORDER BY sum(n) DESC,bucket LIMIT 51`,
      )
      .all(project.id) as { bucket: string | number | null; totals: string }[];
    const { clean } = textMask(db);
    const labels = ctx.ownerLabels ?? new Map<number, string>();
    const name = db.prepare('SELECT name FROM accounts WHERE id=?').pluck();
    function label(bucket: (typeof rows)[number]['bucket']) {
      if (!owner) return clean(String(bucket || 'Not set')).slice(0, 120);
      if (bucket === null) return 'nobody';
      const id = Number(bucket);
      if (id === user.id) return 'you';
      const value = name.get(id) as string | undefined;
      if (value && typed(ctx.text, value)) return safeText(value);
      if (!labels.has(id)) labels.set(id, 'Person ' + (labels.size + 1));
      return labels.get(id)!;
    }
    for (const { bucket, totals } of rows)
      groups.push({ label: label(bucket), stages: JSON.parse(totals) });
  }
  return { counts, groups, stalled: stalledOffers(db, project.id, ctx.clock(), 20) };
}

export function scorecard(db: DB, project: number, now: number) {
  const { weeks, tz, targets } = computeScorecard(db, project, { weeks: '5' }, () => now, {
    includeRevenue: true,
  });
  return { tz, targets, weeks: weeks.map(({ rows, ...week }) => week) };
}

function start(date: string, ctx: ToolContext, offset = 0) {
  const [y, m, d] = date.split('-').map(Number);
  return dayStartIsoInTimeZone(y, m, d, parseTimeZone(ctx.tz) ?? UTC_TIME_ZONE, offset);
}
function today(ctx: ToolContext, offset = 0) {
  return calendarDayInTimeZone(ctx.clock(), parseTimeZone(ctx.tz) ?? UTC_TIME_ZONE, offset);
}

export function revenue(ctx: ToolContext, month?: string) {
  const last = (month ?? today(ctx).slice(0, 7)) + '-01';
  const [y, m] = last.split('-').map(Number);
  return Array.from({ length: month ? 1 : 12 }, (_, i) => {
    const first = new Date(Date.UTC(y, m - i - 1, 1)).toISOString().slice(0, 10);
    const next = new Date(Date.UTC(y, m - i, 1)).toISOString().slice(0, 10);
    const value = revenueBetween(ctx.db, ctx.project.id, start(first, ctx), start(next, ctx));
    return {
      month: first.slice(0, 7),
      won: value.revenue_added,
      lost: value.revenue_lost,
      lost_without_value: value.lost_without_value,
    };
  });
}

type Range = { from?: string; to?: string; id?: number };

// Count companies for campaigns and enrollments for sequences. Each event is dated independently.
// Never multiply counts by joining several one-to-many event tables to one another.
export function results(ctx: ToolContext, sequence: boolean, args: Range) {
  const to = args.to ?? today(ctx);
  const from = args.from ?? new Date(Date.parse(to) - 29 * day).toISOString().slice(0, 10);
  const span = Date.parse(to) - Date.parse(from);
  if (span < 0 || span >= 90 * day) return null;
  const lo = start(from, ctx),
    hi = start(to, ctx, 1);
  const within = (col: string) =>
    `${col}>=@lo AND ${col}<@hi${sequence ? ' AND ' + col + '>=e.created_at' : ''}`;
  const event = (table: string, col: string, condition: string) => `EXISTS (
    SELECT 1 FROM ${table} x WHERE x.project_id=l.project_id AND x.lead_id=l.id
    AND ${within('x.' + col)} AND (${condition}))`;
  const recipient = sequence ? ' AND lower(trim(x.from_email))=e.recipient' : '';
  const incoming = (condition: string) =>
    event('incoming_messages', 'received_at', '(' + condition + ')' + recipient);
  const recorded = (values: string) =>
    // A mailbox writes REPLIED even for automatic replies. Use received_at and the
    // matched recipient above for those, and only count manual outcomes here.
    event('outreach_events', 'created_at', `x.created_by<>'Mailbox' AND x.outcome IN (${values})`) +
    (sequence
      ? ` OR (e.status IN (${values}) AND e.stop_cause<>'REPLIED' AND ${within('e.updated_at')})`
      : '');
  // Public opt-outs have no lead event. Require a sent message in this project
  // to that address before the opt-out. Never count a bounce as an opt-out.
  const optedOut = `EXISTS (SELECT 1 FROM email_messages m
    JOIN email_suppressions u ON u.recipient=lower(trim(m.to_email))
    WHERE m.project_id=l.project_id AND m.lead_id=l.id AND m.status='SENT'
      AND u.reason='Recipient requested unsubscribe.' AND m.created_at<=u.created_at
      AND ${within('u.created_at')}${sequence ? ' AND u.recipient=e.recipient AND m.created_at>=e.created_at' : ''})`;
  const sent = sequence
    ? `(e.schedule_json<>'' AND e.created_at>=@lo AND e.created_at<@hi)
    OR EXISTS (SELECT 1 FROM email_deliveries d WHERE d.project_id=e.project_id AND d.lead_id=e.lead_id
      AND d.delivery_key IN ('funnel:'||e.id||':0','funnel:'||e.id||':1','funnel:'||e.id||':2','funnel:'||e.id||':3')
      AND d.status='SENT'
      AND d.started_at>=@loMs AND d.started_at<@hiMs)`
    : event('email_messages', 'created_at', "x.status='SENT'");
  const bounced = event('email_bounces', 'created_at', sequence ? 'x.recipient=e.recipient' : '1');
  const entity = sequence ? 'funnels' : 'campaigns';
  const join = sequence
    ? `JOIN funnel_enrollments e ON e.project_id=f.project_id AND e.funnel_id=f.id
     JOIN leads l ON l.project_id=e.project_id AND l.id=e.lead_id`
    : 'JOIN leads l ON l.project_id=f.project_id AND l.campaign_id=f.id';
  const fields = [
    'sent',
    'replies',
    'positive_replies',
    'calls_booked',
    'hand_offs',
    'bounces',
    'unsubscribes',
  ] as const;
  const sums = fields.map((k) => 'coalesce(sum(' + k + '),0) AS ' + k).join(',');
  const rows = ctx.db
    .prepare(
      `WITH selected AS (
     SELECT id,project_id,name FROM ${entity} WHERE project_id=@project AND (@id IS NULL OR id=@id)
     ORDER BY id DESC LIMIT 51),
    flags AS (
     SELECT f.id, ${sequence ? 'e.variant' : 'NULL'} AS variant,
       (${sent}) AS sent,
       (${incoming("x.reply_category<>'OUT_OF_OFFICE'")} OR ${recorded("'REPLIED','INTERESTED','CONVERTED'")}) AS replies,
       (${incoming("x.reply_category='INTERESTED'")} OR ${recorded("'INTERESTED','CONVERTED'")}) AS positive_replies,
       ${event('lead_status_events', 'created_at', "x.to_status='CALL_BOOKED' AND x.cause<>'migration'")} AS calls_booked,
       ${event('sales_handoffs', 'given_at', "x.source<>'BEFORE_V2'")} AS hand_offs,
       (${bounced}${sequence ? ` OR (e.stop_cause='BOUNCED' AND ${within('e.updated_at')})` : ''}) AS bounces,
       (${incoming("x.reply_category='UNSUBSCRIBE'")} OR ${recorded("'UNSUBSCRIBED'")} OR ${optedOut}) AS unsubscribes
     FROM selected f ${join})
    SELECT f.id,f.name,NULL variant,${sums} FROM selected f LEFT JOIN flags USING(id) GROUP BY f.id
    ${sequence ? 'UNION ALL SELECT f.id,f.name,variant,' + sums + ' FROM selected f JOIN flags USING(id) GROUP BY f.id,variant' : ''}
    ORDER BY 1 DESC,3`,
    )
    .all({
      project: ctx.project.id,
      id: args.id ?? null,
      lo,
      hi,
      loMs: Date.parse(lo),
      hiMs: Date.parse(hi),
    }) as ({ id: number; name: string; variant: string | null } & Record<
    (typeof fields)[number],
    number
  >)[];
  const { clean } = textMask(ctx.db);
  const results = rows
    .filter((r) => !r.variant)
    .map(({ id, name, variant, ...counts }) => {
      const variants = rows.filter((r) => r.id === id && r.variant);
      return {
        id,
        name: clean(name),
        ...counts,
        variants: variants.some((v) => v.variant === 'B')
          ? Object.fromEntries(
              variants.map((v) => [v.variant, Object.fromEntries(fields.map((k) => [k, v[k]]))]),
            )
          : undefined,
      };
    });
  return { from, to, results };
}
