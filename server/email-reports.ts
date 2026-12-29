import type { Express } from 'express';
import { z } from 'zod';
import { seesHiddenContacts } from './contact-privacy';
import { canReach } from './lead-query';
import type { DB } from './database';
import { HttpError, positiveId } from './validation';
import {
  inWindow,
  loadMessageCounts,
  loadOutcomeSignals,
  messageOutcome,
  sentWindows,
  type MessageCounts,
} from './email-engagement';
import {
  BEST_SEND_TIME_MIN_SAMPLE,
  buildSendTimeCells,
  type EmailActivityPage,
  type EmailActivityRow,
  type EmailCounts,
  type EmailPerformanceReport,
  type EmailRates,
  type SequenceStepMetrics,
  type TemplateRevisionMetrics,
} from '../shared/email-reports';
import { recipientLocalParts, recipientZone } from '../shared/send-later';
import type { FunnelStep } from '../shared/funnels';
import type { Project, User } from '../shared/types';

function rate(count: number, total: number): number | null {
  return total > 0 ? Math.round((count / total) * 10000) / 10000 : null;
}

const noCounts = (): EmailCounts => ({
  sent: 0,
  human_replies: 0,
  positive_replies: 0,
  calls_booked: 0,
  handoffs: 0,
  bounces: 0,
  unsubscribes: 0,
  opens: 0,
  tracked_opens: 0,
  clicks: 0,
  tracked_clicks: 0,
});

/** Emails sent without counting could never show an open or a click, so they are left out. */
const rates = (c: EmailCounts): EmailRates => ({
  reply_rate: rate(c.human_replies, c.sent),
  positive_rate: rate(c.positive_replies, c.sent),
  bounce_rate: rate(c.bounces, c.sent),
  unsubscribe_rate: rate(c.unsubscribes, c.sent),
  open_rate: rate(c.opens, c.tracked_opens),
  click_rate: rate(c.clicks, c.tracked_clicks),
});

function addOpen(c: EmailCounts, tracked: boolean, opened: boolean) {
  if (tracked) c.tracked_opens++;
  if (opened) c.opens++;
}
function addClicks(c: EmailCounts, counted: MessageCounts | undefined) {
  if (counted?.clicks_counted) c.tracked_clicks++;
  if (counted?.click_count) c.clicks++;
}

export function computeEmailPerformanceReport(
  db: DB,
  projectId: number,
  viewerId?: number,
): EmailPerformanceReport {
  // Preload project-scoped outcome signals once into memory for fast, exact window attribution.
  const signals = loadOutcomeSignals(db, projectId);
  const { incomingByLead, bouncesByLead, suppressionsByRecipient, outreachEventsByLead } = signals;
  const counts = loadMessageCounts(db, projectId);

  const callsBookedByLead = new Map<number, number[]>();
  const addLeadTime = (map: Map<number, number[]>, leadId: number, iso: string) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return;
    const list = map.get(leadId) ?? [];
    list.push(ms);
    map.set(leadId, list);
  };
  for (const r of db
    .prepare('SELECT lead_id, created_at FROM sales_calls WHERE project_id=?')
    .all(projectId) as Array<{ lead_id: number; created_at: string }>) {
    addLeadTime(callsBookedByLead, r.lead_id, r.created_at);
  }
  for (const r of db
    .prepare(
      "SELECT lead_id, created_at FROM call_logs WHERE project_id=? AND outcome='MEETING_BOOKED'",
    )
    .all(projectId) as Array<{ lead_id: number; created_at: string }>) {
    addLeadTime(callsBookedByLead, r.lead_id, r.created_at);
  }
  for (const r of db
    .prepare(
      "SELECT lead_id, created_at FROM lead_status_events WHERE project_id=? AND to_status='CALL_BOOKED'",
    )
    .all(projectId) as Array<{ lead_id: number; created_at: string }>) {
    addLeadTime(callsBookedByLead, r.lead_id, r.created_at);
  }

  const handoffsByLead = new Map<number, number[]>();
  for (const r of db
    .prepare('SELECT lead_id, given_at FROM sales_handoffs WHERE project_id=?')
    .all(projectId) as Array<{ lead_id: number; given_at: string }>) {
    addLeadTime(handoffsByLead, r.lead_id, r.given_at);
  }

  // Sequence messages recorded before opens named their email are found by enrollment and step.
  const opensByEnrollmentStep = new Map<string, boolean>();
  for (const o of db
    .prepare(
      `SELECT enrollment_id, step, MAX(open_count) AS opens FROM funnel_message_opens
       WHERE project_id=? AND enrollment_id<>0 GROUP BY enrollment_id, step`,
    )
    .all(projectId) as Array<{ enrollment_id: number; step: number; opens: number }>) {
    opensByEnrollmentStep.set(`${o.enrollment_id}:${o.step}`, o.opens > 0);
  }

  const deliveryKeyByMessageId = new Map<number, string>();
  for (const d of db
    .prepare(
      "SELECT message_id, delivery_key FROM email_deliveries WHERE project_id=? AND message_id IS NOT NULL AND delivery_key LIKE 'funnel:%'",
    )
    .all(projectId) as Array<{ message_id: number; delivery_key: string }>) {
    deliveryKeyByMessageId.set(d.message_id, d.delivery_key);
  }

  // Load all SENT emails in this project (for template attribution + best send times).
  const sentMessages = db
    .prepare(
      `SELECT m.id, m.lead_id, lower(trim(m.to_email)) AS recipient, m.created_at,
              m.recipient_zone,m.kind, m.template_id, COALESCE(m.template_revision, 1) AS template_revision,
              COALESCE(l.country, '') AS country
       FROM email_messages m
       LEFT JOIN leads l ON l.id = m.lead_id AND l.project_id = m.project_id
       WHERE m.project_id=? AND m.status='SENT'
       ORDER BY m.created_at DESC, m.id DESC`,
    )
    .all(projectId) as Array<{
    id: number;
    lead_id: number;
    recipient: string;
    created_at: string;
    kind: string;
    template_id: number | null;
    template_revision: number;
    recipient_zone: string;
    country: string;
  }>;

  const sentWithBounds = sentWindows(sentMessages);

  // 1) By template revision
  const tplMeta = new Map<number, { name: string; purpose: string; status: string }>();
  for (const t of db
    .prepare('SELECT id, name, purpose, status FROM project_email_templates WHERE project_id=?')
    .all(projectId) as Array<{ id: number; name: string; purpose: string; status: string }>) {
    tplMeta.set(t.id, t);
  }
  const privateRevisions = new Set(
    db
      .prepare(
        `SELECT r.template_id||':'||r.revision FROM email_template_revisions r
      JOIN project_email_templates t ON t.id=r.template_id AND t.project_id=r.project_id
      WHERE r.project_id=? AND (r.availability='me' OR t.availability='me') AND t.owner_id IS NOT ?`,
      )
      .pluck()
      .all(projectId, viewerId ?? -1) as string[],
  );
  const tplRevNames = new Map<string, string>();
  for (const r of db
    .prepare('SELECT template_id, revision, name FROM email_template_revisions WHERE project_id=?')
    .all(projectId) as Array<{ template_id: number; revision: number; name: string }>) {
    tplRevNames.set(`${r.template_id}:${r.revision}`, r.name);
  }

  const tplBuckets = new Map<
    string,
    EmailCounts & {
      template_id: number;
      template_revision: number;
      template_name: string;
      purpose: string;
      status: string;
    }
  >();

  const overall = noCounts();

  // 3) Best send times accumulator (only kind='outreach')
  const sendTimeMap = new Map<
    string,
    { weekday: number; hour: number; sent: number; replies: number }
  >();

  for (const msg of sentWithBounds) {
    if (!Number.isFinite(msg.startMs)) continue;
    const inc = incomingByLead.get(msg.lead_id) ?? [];
    const { replied, bounced, unsubscribed } = messageOutcome(signals, msg);
    const events = outreachEventsByLead.get(msg.lead_id) ?? [];
    const positiveReplied =
      inc.some(
        (i) =>
          i.from_email === msg.recipient &&
          (i.reply_category === 'INTERESTED' || i.reply_category === 'REFERRAL') &&
          inWindow(i.received_ms, msg.startMs, msg.endMs),
      ) ||
      events.some(
        (e) =>
          (e.outcome === 'INTERESTED' || e.outcome === 'CONVERTED') &&
          inWindow(e.ms, msg.startMs, msg.companyEnd),
      );
    const callBooked = (callsBookedByLead.get(msg.lead_id) ?? []).some((ms) =>
      inWindow(ms, msg.startMs, msg.companyEnd),
    );
    const handoff = (handoffsByLead.get(msg.lead_id) ?? []).some((ms) =>
      inWindow(ms, msg.startMs, msg.companyEnd),
    );
    const dKey = deliveryKeyByMessageId.get(msg.id);
    const counted = counts.get(msg.id);
    const byStep = dKey ? opensByEnrollmentStep.get(dKey.slice('funnel:'.length)) : undefined;
    const opened = byStep || Boolean(counted?.open_count);
    const openTracked = byStep !== undefined || Boolean(counted?.opens_counted);
    const add = (bucket: EmailCounts) => {
      bucket.sent++;
      if (replied) bucket.human_replies++;
      if (positiveReplied) bucket.positive_replies++;
      if (callBooked) bucket.calls_booked++;
      if (handoff) bucket.handoffs++;
      if (bounced) bucket.bounces++;
      if (unsubscribed) bucket.unsubscribes++;
      addOpen(bucket, openTracked, opened);
      addClicks(bucket, counted);
    };

    if (
      msg.template_id !== null &&
      !privateRevisions.has(`${msg.template_id}:${msg.template_revision}`)
    ) {
      const key = `${msg.template_id}:${msg.template_revision}`;
      let bucket = tplBuckets.get(key);
      if (!bucket) {
        const meta = tplMeta.get(msg.template_id);
        bucket = {
          template_id: msg.template_id,
          template_revision: msg.template_revision,
          template_name: tplRevNames.get(key) || meta?.name || `Template #${msg.template_id}`,
          purpose: meta?.purpose || 'first_email',
          status: meta?.status || 'DRAFT',
          ...noCounts(),
        };
        tplBuckets.set(key, bucket);
      }
      add(bucket);
    }

    if (msg.kind === 'outreach') {
      add(overall);
      const local = recipientLocalParts(
        msg.startMs,
        msg.recipient_zone || recipientZone(msg.country),
      );
      const cellKey = `${local.isoWeekday}:${local.hour}`;
      let cell = sendTimeMap.get(cellKey);
      if (!cell) {
        cell = { weekday: local.isoWeekday, hour: local.hour, sent: 0, replies: 0 };
        sendTimeMap.set(cellKey, cell);
      }
      cell.sent++;
      if (replied) cell.replies++;
    }
  }

  const byTemplateRevision: TemplateRevisionMetrics[] = [...tplBuckets.values()]
    .sort(
      (a, b) =>
        b.sent - a.sent ||
        a.template_id - b.template_id ||
        b.template_revision - a.template_revision,
    )
    .map((b) => ({
      ...b,
      ...rates(b),
    }));

  // 2) By sequence step
  const funnels = db
    .prepare('SELECT id, name, status, steps_json FROM funnels WHERE project_id=? ORDER BY id DESC')
    .all(projectId) as Array<{ id: number; name: string; status: string; steps_json: string }>;

  const stepBuckets = new Map<
    string,
    EmailCounts & {
      funnel_id: number;
      funnel_name: string;
      funnel_status: string;
      step: number;
      step_number: number;
      channel: string;
      label: string;
    }
  >();

  for (const f of funnels) {
    let steps: FunnelStep[] = [];
    try {
      const parsed = JSON.parse(f.steps_json);
      if (Array.isArray(parsed)) steps = parsed as FunnelStep[];
    } catch {
      steps = [];
    }
    steps.forEach((s, idx) => {
      const channel = s.channel ?? 'email';
      const label = (channel === 'email' ? s.subject : s.title || s.note) || `Step ${idx + 1}`;
      stepBuckets.set(`${f.id}:${idx}`, {
        funnel_id: f.id,
        funnel_name: f.name,
        funnel_status: f.status,
        step: idx,
        step_number: idx + 1,
        channel,
        label: String(label).slice(0, 120),
        ...noCounts(),
      });
    });
  }

  // Gather sent deliveries per enrollment.
  const deliveriesByEnrollment = new Map<
    number,
    Array<{ step: number; startedAt: number; messageId?: number | null }>
  >();
  for (const d of db
    .prepare(
      `SELECT delivery_key, started_at, message_id
       FROM email_deliveries
       WHERE project_id=? AND status='SENT' AND delivery_key LIKE 'funnel:%'`,
    )
    .all(projectId) as Array<{
    delivery_key: string;
    started_at: number;
    message_id: number | null;
  }>) {
    const m = /^funnel:(\d+):(\d+)$/.exec(d.delivery_key);
    if (!m) continue;
    const enrId = Number(m[1]);
    const step = Number(m[2]);
    const list = deliveriesByEnrollment.get(enrId) ?? [];
    list.push({ step, startedAt: Number(d.started_at), messageId: d.message_id });
    deliveriesByEnrollment.set(enrId, list);
  }

  const enrollments = db
    .prepare(
      `SELECT id, funnel_id, lead_id, lower(trim(recipient)) AS recipient,
              status, stop_cause, schedule_json, first_message_id, created_at, updated_at
       FROM funnel_enrollments
       WHERE project_id=?`,
    )
    .all(projectId) as Array<{
    id: number;
    funnel_id: number;
    lead_id: number;
    recipient: string;
    status: string;
    stop_cause: string;
    schedule_json: string;
    first_message_id: number | null;
    created_at: string;
    updated_at: string;
  }>;

  const latestStepBefore = (
    sentSteps: Array<{ step: number; startedAt: number }>,
    eventMs: number,
  ): number | null => {
    let chosen: number | null = null;
    for (const s of sentSteps) {
      if (s.startedAt <= eventMs) chosen = s.step;
      else break;
    }
    return chosen;
  };

  // Compare all touches at the company for company outcomes, and only the
  // recipient's touches for address outcomes. A later enrollment closes the window.
  const touches = new Map<number, { id: number; recipient: string; ms: number }[]>();
  for (const enr of enrollments) {
    const steps = deliveriesByEnrollment.get(enr.id) ?? [];
    if (enr.schedule_json && !steps.some((s) => s.step === 0))
      steps.push({
        step: 0,
        startedAt: Date.parse(enr.created_at),
        messageId: enr.first_message_id,
      });
    steps.sort((a, b) => a.startedAt - b.startedAt || a.step - b.step);
    deliveriesByEnrollment.set(enr.id, steps);
    const list = touches.get(enr.lead_id) ?? [];
    for (const step of steps)
      list.push({ id: enr.id, recipient: enr.recipient, ms: step.startedAt });
    touches.set(enr.lead_id, list);
  }
  for (const list of touches.values()) list.sort((a, b) => b.ms - a.ms || b.id - a.id);
  for (const enr of enrollments) {
    const sentSteps = deliveriesByEnrollment.get(enr.id)!;
    if (!sentSteps.length) continue;
    const owns = (ms: number, company = false) =>
      touches
        .get(enr.lead_id)
        ?.find((t) => t.ms <= ms && (company || t.recipient === enr.recipient))?.id === enr.id;

    for (const s of sentSteps) {
      const bucket = stepBuckets.get(`${enr.funnel_id}:${s.step}`);
      if (!bucket) continue;
      bucket.sent++;
      const opened = opensByEnrollmentStep.get(`${enr.id}:${s.step}`);
      addOpen(bucket, opened !== undefined, Boolean(opened));
      if (s.messageId) addClicks(bucket, counts.get(s.messageId));
    }

    const updatedMs = Date.parse(enr.updated_at);

    // Human reply: attribute to the latest step sent before the first human reply after joining.
    const inc = (incomingByLead.get(enr.lead_id) ?? [])
      .filter(
        (i) =>
          i.from_email === enr.recipient &&
          i.reply_category !== 'OUT_OF_OFFICE' &&
          owns(i.received_ms),
      )
      .sort((a, b) => a.received_ms - b.received_ms);
    let replyStep: number | null = null;
    if (inc.length) {
      replyStep = latestStepBefore(sentSteps, inc[0].received_ms);
    } else if (['REPLIED', 'INTERESTED', 'CONVERTED'].includes(enr.status) && owns(updatedMs)) {
      replyStep = latestStepBefore(sentSteps, updatedMs);
    }
    if (replyStep !== null) {
      const b = stepBuckets.get(`${enr.funnel_id}:${replyStep}`);
      if (b) b.human_replies++;
    }

    // Positive reply
    const posInc = inc.find(
      (i) => i.reply_category === 'INTERESTED' || i.reply_category === 'REFERRAL',
    );
    let posStep: number | null = null;
    if (posInc) {
      posStep = latestStepBefore(sentSteps, posInc.received_ms);
    } else if (['INTERESTED', 'CONVERTED'].includes(enr.status) && owns(updatedMs)) {
      posStep = latestStepBefore(sentSteps, updatedMs);
    }
    if (posStep !== null) {
      const b = stepBuckets.get(`${enr.funnel_id}:${posStep}`);
      if (b) b.positive_replies++;
    }

    // Calls booked
    const firstCallMs = (callsBookedByLead.get(enr.lead_id) ?? [])
      .filter((ms) => owns(ms, true))
      .sort((a, b) => a - b)[0];
    if (firstCallMs !== undefined) {
      const st = latestStepBefore(sentSteps, firstCallMs);
      if (st !== null) {
        const b = stepBuckets.get(`${enr.funnel_id}:${st}`);
        if (b) b.calls_booked++;
      }
    }

    // Hand-offs
    const firstHandoffMs = (handoffsByLead.get(enr.lead_id) ?? [])
      .filter((ms) => owns(ms, true))
      .sort((a, b) => a - b)[0];
    if (firstHandoffMs !== undefined) {
      const st = latestStepBefore(sentSteps, firstHandoffMs);
      if (st !== null) {
        const b = stepBuckets.get(`${enr.funnel_id}:${st}`);
        if (b) b.handoffs++;
      }
    }

    // Bounces
    const firstBounceMs = (bouncesByLead.get(enr.lead_id) ?? [])
      .filter((b) => b.recipient === enr.recipient && owns(b.ms))
      .map((b) => b.ms)
      .sort((a, b) => a - b)[0];
    const bounceStep =
      firstBounceMs !== undefined
        ? latestStepBefore(sentSteps, firstBounceMs)
        : enr.stop_cause === 'BOUNCED' && owns(updatedMs)
          ? latestStepBefore(sentSteps, updatedMs)
          : null;
    if (bounceStep !== null) {
      const b = stepBuckets.get(`${enr.funnel_id}:${bounceStep}`);
      if (b) b.bounces++;
    }

    // Unsubscribes
    const firstUnsubMs = (suppressionsByRecipient.get(`${enr.lead_id}:${enr.recipient}`) ?? [])
      .filter((ms) => owns(ms))
      .sort((a, b) => a - b)[0];
    const unsubStep = firstUnsubMs !== undefined ? latestStepBefore(sentSteps, firstUnsubMs) : null;
    if (unsubStep !== null) {
      const b = stepBuckets.get(`${enr.funnel_id}:${unsubStep}`);
      if (b) b.unsubscribes++;
    }
  }

  const bySequenceStep: SequenceStepMetrics[] = [...stepBuckets.values()].map((b) => ({
    ...b,
    ...rates(b),
  }));

  const { cells, top } = buildSendTimeCells([...sendTimeMap.values()], BEST_SEND_TIME_MIN_SAMPLE);

  return {
    overall: { ...overall, ...rates(overall) },
    by_template_revision: byTemplateRevision,
    by_sequence_step: bySequenceStep,
    best_send_times: cells,
    top_send_times: top,
    min_sample: BEST_SEND_TIME_MIN_SAMPLE,
    opens_note:
      'Opens are approximate (many email clients block or pre-load images) and are shown as secondary signals only. ' +
      'Open and click rates use only emails sent with counting on, so older emails do not lower them. ' +
      'Clicks that look like a security scanner are left out.',
  };
}

const activityQuery = z
  .object({
    activity: z.enum(['all', 'clicked', 'opened']).default('all'),
    days: z.enum(['7', '30']).default('7'),
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  })
  .strict();

// The open ledger stores the first and latest timestamps and a lifetime total.
// Filter on the last matching event, keeping both counts for the whole email.
function emailActivity(
  db: DB,
  projectId: number,
  query: z.infer<typeof activityQuery>,
  nowMs: number,
): EmailActivityPage {
  const pageSize = 25;
  const rows = db
    .prepare(
      `
    WITH events AS (
      SELECT lead_id,message_id,COUNT(*) clicks,0 opens,MAX(clicked_ms) click_ms,NULL open_ms
      FROM email_link_clicks WHERE project_id=@project AND automatic=0
      GROUP BY lead_id,message_id
      UNION ALL
      SELECT lead_id,message_id,0,open_count,NULL,
        round(unixepoch(coalesce(last_opened_at,first_opened_at),'subsec')*1000)
      FROM funnel_message_opens
      WHERE project_id=@project AND message_id IS NOT NULL AND open_count>0
    ), activity AS (
      SELECT lead_id,message_id,sum(clicks) clicks,sum(opens) opens,
        MAX(CASE @activity WHEN 'clicked' THEN click_ms WHEN 'opened' THEN open_ms
            ELSE coalesce(click_ms,open_ms) END) last_activity_ms
      FROM events GROUP BY lead_id,message_id
      HAVING last_activity_ms>=@since
    )
    SELECT e.*,l.name company,a.name owner,m.to_email,m.subject
    FROM activity e
    JOIN email_messages m ON m.project_id=@project AND m.lead_id=e.lead_id
      AND m.id=e.message_id AND m.status='SENT'
    JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
    LEFT JOIN accounts a ON a.id=l.assigned_to
    ORDER BY e.last_activity_ms DESC,e.message_id DESC LIMIT @limit OFFSET @offset
  `,
    )
    .all({
      project: projectId,
      activity: query.activity,
      since: nowMs - Number(query.days) * 86_400_000,
      limit: pageSize + 1,
      offset: (query.page - 1) * pageSize,
    }) as EmailActivityRow[];
  return { rows: rows.slice(0, pageSize), has_more: rows.length > pageSize };
}

export function installEmailReports(
  app: Express,
  deps: {
    db: DB;
    clock?: () => number;
    getProject: (db: DB, id: number, user: User) => Project;
  },
) {
  const { db, getProject } = deps;

  app.get('/api/projects/:projectId/reports/email-activity', (req, res) => {
    if (req.user.role === 'sales' || !seesHiddenContacts(req))
      throw new HttpError(403, 'Sales cannot view outreach performance reports.');
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.viewAs && !canReach(db, req.viewAs, project.id))
      throw new HttpError(404, 'Project not found.');
    const query = activityQuery.parse(req.query);
    res
      .set('Cache-Control', 'no-store')
      .json(emailActivity(db, project.id, query, deps.clock?.() ?? Date.now()));
  });

  app.get('/api/projects/:projectId/reports/email-performance', (req, res) => {
    if (req.user.role === 'sales') {
      throw new HttpError(403, 'Sales cannot view outreach performance reports.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(computeEmailPerformanceReport(db, project.id, req.user.id));
  });
}
