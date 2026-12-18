import type { Express } from 'express';
import type { DB } from './database';
import { HttpError, positiveId } from './validation';
import {
  BEST_SEND_TIME_MIN_SAMPLE,
  buildSendTimeCells,
  type EmailPerformanceReport,
  type SequenceStepMetrics,
  type TemplateRevisionMetrics,
} from '../shared/email-reports';
import { recipientLocalParts, recipientZone } from '../shared/send-later';
import type { FunnelStep } from '../shared/funnels';
import type { Project, User } from '../shared/types';

function rate(count: number, total: number): number | null {
  return total > 0 ? Math.round((count / total) * 10000) / 10000 : null;
}

interface IncomingRow {
  lead_id: number;
  from_email: string;
  reply_category: string;
  received_ms: number;
}

interface TimeEvent {
  lead_id: number;
  ms: number;
  recipient?: string;
  outcome?: string;
}

function inWindow(ms: number, startMs: number, endMs: number): boolean {
  return Number.isFinite(ms) && ms >= startMs && ms < endMs;
}

export function computeEmailPerformanceReport(
  db: DB,
  projectId: number,
  viewerId?: number,
): EmailPerformanceReport {
  // Preload project-scoped outcome signals once into memory for fast, exact window attribution.
  const incomingByLead = new Map<number, IncomingRow[]>();
  const rawIncoming = db
    .prepare(
      `SELECT lead_id, lower(trim(from_email)) AS from_email, COALESCE(reply_category,'') AS reply_category, received_at
       FROM incoming_messages
       WHERE project_id=? AND lead_id IS NOT NULL`,
    )
    .all(projectId) as Array<{
    lead_id: number;
    from_email: string;
    reply_category: string;
    received_at: string;
  }>;
  for (const r of rawIncoming) {
    const ms = Date.parse(r.received_at);
    if (!Number.isFinite(ms)) continue;
    const list = incomingByLead.get(r.lead_id) ?? [];
    list.push({
      lead_id: r.lead_id,
      from_email: r.from_email,
      reply_category: r.reply_category,
      received_ms: ms,
    });
    incomingByLead.set(r.lead_id, list);
  }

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

  const bouncesByLead = new Map<number, TimeEvent[]>();
  for (const r of db
    .prepare(
      'SELECT lead_id, lower(trim(recipient)) AS recipient, created_at FROM email_bounces WHERE project_id=? AND lead_id IS NOT NULL',
    )
    .all(projectId) as Array<{ lead_id: number; recipient: string; created_at: string }>) {
    const ms = Date.parse(r.created_at);
    if (!Number.isFinite(ms)) continue;
    const list = bouncesByLead.get(r.lead_id) ?? [];
    list.push({ lead_id: r.lead_id, recipient: r.recipient, ms });
    bouncesByLead.set(r.lead_id, list);
  }

  const suppressionsByRecipient = new Map<string, number[]>();
  for (const r of db
    .prepare(
      // A workspace suppression is counted once, on the last delivery to this
      // address. An inbound message, when available, determines its project and lead.
      `SELECT lower(trim(s.recipient)) AS recipient,s.created_at,m.lead_id
       FROM email_suppressions s JOIN email_messages m ON m.id=(
         SELECT x.id FROM email_messages x WHERE x.status='SENT'
           AND lower(trim(x.to_email))=s.recipient AND x.created_at<=s.created_at
           AND (s.incoming_message_id IS NULL OR EXISTS(
             SELECT 1 FROM incoming_messages i WHERE i.id=s.incoming_message_id AND i.project_id=x.project_id AND i.lead_id=x.lead_id))
         ORDER BY x.created_at DESC,x.id DESC LIMIT 1)
       WHERE m.project_id=? AND s.source NOT IN ('bounce','import')`,
    )
    .all(projectId) as Array<{ lead_id: number; recipient: string; created_at: string }>) {
    const ms = Date.parse(r.created_at);
    if (!Number.isFinite(ms)) continue;
    const list = suppressionsByRecipient.get(`${r.lead_id}:${r.recipient}`) ?? [];
    list.push(ms);
    suppressionsByRecipient.set(`${r.lead_id}:${r.recipient}`, list);
  }

  const outreachEventsByLead = new Map<number, TimeEvent[]>();
  for (const r of db
    .prepare(
      `SELECT lead_id, outcome, created_at FROM outreach_events o WHERE project_id=?
      AND (outcome<>'UNSUBSCRIBED' OR NOT EXISTS(SELECT 1 FROM email_suppressions s WHERE s.created_at=o.created_at))`,
    )
    .all(projectId) as Array<{ lead_id: number; outcome: string; created_at: string }>) {
    const ms = Date.parse(r.created_at);
    if (!Number.isFinite(ms)) continue;
    const list = outreachEventsByLead.get(r.lead_id) ?? [];
    list.push({ lead_id: r.lead_id, outcome: r.outcome, ms });
    outreachEventsByLead.set(r.lead_id, list);
  }

  const opensByEnrollmentStep = new Set<string>();
  const openRows = db
    .prepare(
      'SELECT enrollment_id, step FROM funnel_message_opens WHERE project_id=? AND open_count>0',
    )
    .all(projectId) as Array<{ enrollment_id: number; step: number }>;
  for (const o of openRows) {
    opensByEnrollmentStep.add(`${o.enrollment_id}:${o.step}`);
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

  // Descending (time,id) gives even simultaneous sends a deterministic winner.
  const nextCompany = new Map<number, number>();
  const nextAddress = new Map<string, number>();
  const sentWithBounds = sentMessages.map((msg) => {
    const startMs = Date.parse(msg.created_at);
    const key = `${msg.lead_id}:${msg.recipient}`;
    const endMs = nextAddress.get(key) ?? Infinity;
    const companyEnd = nextCompany.get(msg.lead_id) ?? Infinity;
    nextAddress.set(key, startMs);
    nextCompany.set(msg.lead_id, startMs);
    return { ...msg, startMs, endMs, companyEnd };
  });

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
    {
      template_id: number;
      template_revision: number;
      template_name: string;
      purpose: string;
      status: string;
      sent: number;
      human_replies: number;
      positive_replies: number;
      calls_booked: number;
      handoffs: number;
      bounces: number;
      unsubscribes: number;
      opens: number;
    }
  >();

  // 3) Best send times accumulator (only kind='outreach')
  const sendTimeMap = new Map<
    string,
    { weekday: number; hour: number; sent: number; replies: number }
  >();

  for (const msg of sentWithBounds) {
    if (!Number.isFinite(msg.startMs)) continue;
    const inc = incomingByLead.get(msg.lead_id) ?? [];
    const humanReplied = inc.some(
      (i) =>
        i.from_email === msg.recipient &&
        i.reply_category !== 'OUT_OF_OFFICE' &&
        inWindow(i.received_ms, msg.startMs, msg.endMs),
    );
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
    const bounced = (bouncesByLead.get(msg.lead_id) ?? []).some(
      (b) => b.recipient === msg.recipient && inWindow(b.ms, msg.startMs, msg.endMs),
    );
    const unsubscribed =
      (suppressionsByRecipient.get(`${msg.lead_id}:${msg.recipient}`) ?? []).some((ms) =>
        inWindow(ms, msg.startMs, msg.endMs),
      ) ||
      events.some(
        (e) => e.outcome === 'UNSUBSCRIBED' && inWindow(e.ms, msg.startMs, msg.companyEnd),
      );

    const dKey = deliveryKeyByMessageId.get(msg.id);
    let opened = false;
    if (dKey) {
      const m = /^funnel:(\d+):(\d+)$/.exec(dKey);
      if (m && opensByEnrollmentStep.has(`${m[1]}:${m[2]}`)) opened = true;
    }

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
          sent: 0,
          human_replies: 0,
          positive_replies: 0,
          calls_booked: 0,
          handoffs: 0,
          bounces: 0,
          unsubscribes: 0,
          opens: 0,
        };
        tplBuckets.set(key, bucket);
      }
      bucket.sent++;
      if (humanReplied) bucket.human_replies++;
      if (positiveReplied) bucket.positive_replies++;
      if (callBooked) bucket.calls_booked++;
      if (handoff) bucket.handoffs++;
      if (bounced) bucket.bounces++;
      if (unsubscribed) bucket.unsubscribes++;
      if (opened) bucket.opens++;
    }

    if (msg.kind === 'outreach') {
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
      if (humanReplied) cell.replies++;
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
      reply_rate: rate(b.human_replies, b.sent),
      positive_rate: rate(b.positive_replies, b.sent),
      bounce_rate: rate(b.bounces, b.sent),
      unsubscribe_rate: rate(b.unsubscribes, b.sent),
      open_rate: rate(b.opens, b.sent),
    }));

  // 2) By sequence step
  const funnels = db
    .prepare('SELECT id, name, status, steps_json FROM funnels WHERE project_id=? ORDER BY id DESC')
    .all(projectId) as Array<{ id: number; name: string; status: string; steps_json: string }>;

  const stepBuckets = new Map<
    string,
    {
      funnel_id: number;
      funnel_name: string;
      funnel_status: string;
      step: number;
      step_number: number;
      channel: string;
      label: string;
      sent: number;
      human_replies: number;
      positive_replies: number;
      calls_booked: number;
      handoffs: number;
      bounces: number;
      unsubscribes: number;
      opens: number;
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
        sent: 0,
        human_replies: 0,
        positive_replies: 0,
        calls_booked: 0,
        handoffs: 0,
        bounces: 0,
        unsubscribes: 0,
        opens: 0,
      });
    });
  }

  // Gather sent deliveries per enrollment.
  const deliveriesByEnrollment = new Map<number, Array<{ step: number; startedAt: number }>>();
  for (const d of db
    .prepare(
      `SELECT delivery_key, started_at
       FROM email_deliveries
       WHERE project_id=? AND status='SENT' AND delivery_key LIKE 'funnel:%'`,
    )
    .all(projectId) as Array<{ delivery_key: string; started_at: number }>) {
    const m = /^funnel:(\d+):(\d+)$/.exec(d.delivery_key);
    if (!m) continue;
    const enrId = Number(m[1]);
    const step = Number(m[2]);
    const list = deliveriesByEnrollment.get(enrId) ?? [];
    list.push({ step, startedAt: Number(d.started_at) });
    deliveriesByEnrollment.set(enrId, list);
  }

  const enrollments = db
    .prepare(
      `SELECT id, funnel_id, lead_id, lower(trim(recipient)) AS recipient,
              status, stop_cause, schedule_json, created_at, updated_at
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
      steps.push({ step: 0, startedAt: Date.parse(enr.created_at) });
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
      if (opensByEnrollmentStep.has(`${enr.id}:${s.step}`)) {
        bucket.opens++;
      }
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
    reply_rate: rate(b.human_replies, b.sent),
    positive_rate: rate(b.positive_replies, b.sent),
    bounce_rate: rate(b.bounces, b.sent),
    unsubscribe_rate: rate(b.unsubscribes, b.sent),
    open_rate: rate(b.opens, b.sent),
  }));

  const { cells, top } = buildSendTimeCells([...sendTimeMap.values()], BEST_SEND_TIME_MIN_SAMPLE);

  return {
    by_template_revision: byTemplateRevision,
    by_sequence_step: bySequenceStep,
    best_send_times: cells,
    top_send_times: top,
    min_sample: BEST_SEND_TIME_MIN_SAMPLE,
    opens_note:
      'Opens are approximate (many email clients block or pre-load images) and are shown as secondary signals only.',
  };
}

export function installEmailReports(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
  },
) {
  const { db, getProject } = deps;

  app.get('/api/projects/:projectId/reports/email-performance', (req, res) => {
    if (req.user.role === 'sales') {
      throw new HttpError(403, 'Sales cannot view outreach performance reports.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(computeEmailPerformanceReport(db, project.id, req.user.id));
  });
}
