import type { DB, Secrets } from './database';
import {
  dispatchProjectAlert,
  readAlertPreferences,
  type DispatchAlertInput,
  type SendWebhook,
} from './alerts';
import { latestCallSql } from './calls';
import { notifyProject } from './notifications';
import { readWorkingHours } from './sales';
import { stageSql } from './stages';
import { notifyLead } from './workspace';
import {
  calendarDayInWorkingHours,
  inWorkingHours,
  overdueLabel,
  waitLabel,
  workingMinutesBetween,
} from '../shared/sales';

type ReminderEvent =
  | 'handoff_waiting'
  | 'deal_won'
  | 'deal_lost'
  | 'mailbox_paused'
  | 'call_starting'
  | 'callback_due';

const CALL_STARTING_WINDOW_MS = 15 * 60_000;

/**
 * Single scheduler tick for workspace bell notifications and project alert webhooks:
 * - Sales hand-off waiting more than 2 working hours (or configured answer_within_minutes) with no owner action
 * - Deal marked Won / Lost
 * - Mailbox paused automatically
 * - Booked call starting within 15 minutes (bell goes ONLY to the call's owner)
 * - BDA callback due now (fires during working hours)
 *
 * Every delivery is guarded by `alert_reminders_sent` so each alert is sent at most once.
 */
export function createReminders(options: {
  db: DB;
  secrets: Secrets;
  origin?: string;
  sendWebhook?: SendWebhook;
  clock?: () => number;
}) {
  const { db, secrets, origin, sendWebhook } = options;
  const clock = options.clock ?? Date.now;
  let running = false;

  const claim = (projectId: number, eventKey: string, stamp: string): boolean =>
    db
      .prepare(
        'INSERT OR IGNORE INTO alert_reminders_sent (project_id, event_key, sent_at) VALUES (?, ?, ?)',
      )
      .run(projectId, eventKey, stamp).changes > 0;

  const leadUrl = (projectId: number, leadId: number) =>
    origin ? `${origin}/#projects/${projectId}/leads/${leadId}` : undefined;

  async function fireEvent(params: {
    projectId: number;
    event: ReminderEvent;
    dedupeKey: string;
    stamp: string;
    bellFn: () => void;
    webhookInput: DispatchAlertInput;
  }): Promise<number> {
    const prefs = readAlertPreferences(db, params.projectId);
    const bellOn = Boolean(prefs[`bell_${params.event}`]);
    const webhookOn =
      Boolean(prefs.enabled) && Boolean(prefs.webhook_url) && Boolean(prefs[`on_${params.event}`]);
    let count = 0;

    if (bellOn && claim(params.projectId, `bell:${params.dedupeKey}`, params.stamp)) {
      params.bellFn();
      count++;
    }
    if (webhookOn && claim(params.projectId, `webhook:${params.dedupeKey}`, params.stamp)) {
      const ok = await dispatchProjectAlert(
        db,
        secrets,
        params.projectId,
        params.event,
        params.webhookInput,
        sendWebhook,
      );
      if (ok) count++;
    }
    return count;
  }

  async function tick(): Promise<{ sent: number }> {
    if (!db.open || running) return { sent: 0 };
    running = true;
    let sent = 0;
    try {
      const nowMs = clock();
      const stamp = new Date(nowMs).toISOString();
      const hours = readWorkingHours(db);
      const today = calendarDayInWorkingHours(nowMs, hours);

      // 1. Sales hand-off waiting more than 2 working hours (or configured threshold) with no owner action
      const handoffs = db
        .prepare(
          `SELECT h.id, h.project_id, h.lead_id, h.given_at, l.name AS lead_name
           FROM sales_handoffs h
           JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
           JOIN projects p ON p.id = h.project_id
           WHERE p.archived_at IS NULL
             AND l.archived_at IS NULL
             AND h.owner_id IS NULL
             AND h.taken_at IS NULL
             AND (h.later_on IS NULL OR h.later_on <= ?)
             AND (${stageSql}) NOT IN ('WON', 'LOST', 'LATER')
             AND NOT EXISTS (
               SELECT 1 FROM sales_calls sc
               WHERE sc.project_id = h.project_id AND sc.lead_id = h.lead_id AND sc.created_at >= h.given_at
             )
             AND NOT EXISTS (
               SELECT 1 FROM deals d
               WHERE d.project_id = h.project_id AND d.lead_id = h.lead_id
             )`,
        )
        .all(today) as Array<{
        id: number;
        project_id: number;
        lead_id: number;
        given_at: string;
        lead_name: string;
      }>;

      for (const h of handoffs) {
        if (!db.open) break;
        const waited = workingMinutesBetween(h.given_at, stamp, hours);
        if (waited <= hours.answer_within_minutes) continue;
        const thresholdText = overdueLabel(hours.answer_within_minutes).toLowerCase();
        sent += await fireEvent({
          projectId: h.project_id,
          event: 'handoff_waiting',
          dedupeKey: `handoff_waiting:${h.id}`,
          stamp,
          bellFn: () =>
            notifyLead(
              db,
              h.project_id,
              h.lead_id,
              'sales',
              `${h.lead_name}: Sales hand-off waiting (${thresholdText})`,
            ),
          webhookInput: {
            text: `${h.lead_name}: Sales hand-off waiting (${waitLabel(waited)}, ${thresholdText})`,
            lead_id: h.lead_id,
            lead_name: h.lead_name,
            link: leadUrl(h.project_id, h.lead_id),
            details: {
              handoff_id: h.id,
              waiting_minutes: waited,
            },
          },
        });
      }

      // 2 & 3. Deal marked Won / Lost
      const deals = db
        .prepare(
          `SELECT d.id, d.project_id, d.lead_id, d.outcome, d.plan, d.lost_reason, l.name AS lead_name
           FROM deals d
           JOIN leads l ON l.id = d.lead_id AND l.project_id = d.project_id
           JOIN projects p ON p.id = d.project_id
           WHERE p.archived_at IS NULL
             AND l.archived_at IS NULL
             AND d.outcome IN ('WON', 'LOST')`,
        )
        .all() as Array<{
        id: number;
        project_id: number;
        lead_id: number;
        outcome: 'WON' | 'LOST';
        plan: string;
        lost_reason: string;
        lead_name: string;
      }>;

      for (const d of deals) {
        if (!db.open) break;
        const event: ReminderEvent = d.outcome === 'WON' ? 'deal_won' : 'deal_lost';
        const verb = d.outcome === 'WON' ? 'Won' : 'Lost';
        sent += await fireEvent({
          projectId: d.project_id,
          event,
          dedupeKey: `${event}:${d.id}`,
          stamp,
          bellFn: () =>
            notifyLead(db, d.project_id, d.lead_id, 'sales', `${d.lead_name}: deal marked ${verb}`),
          webhookInput: {
            text: `${d.lead_name}: deal marked ${verb}`,
            lead_id: d.lead_id,
            lead_name: d.lead_name,
            link: leadUrl(d.project_id, d.lead_id),
            details: {
              deal_id: d.id,
              outcome: d.outcome,
              ...(d.outcome === 'WON' && d.plan ? { plan: d.plan } : {}),
              ...(d.outcome === 'LOST' && d.lost_reason ? { lost_reason: d.lost_reason } : {}),
            },
          },
        });
      }

      // 4. Mailbox paused automatically (excludes manual pauses)
      const pausedMailboxes = db
        .prepare(
          `SELECT m.id, m.project_id, m.from_email, m.paused_at, m.pause_reason, m.pause_detail
           FROM mailboxes m
           JOIN projects p ON p.id = m.project_id
           WHERE p.archived_at IS NULL
             AND m.active = 1
             AND m.paused_at IS NOT NULL
             AND m.pause_reason != ''
             AND m.pause_reason != 'MANUAL'`,
        )
        .all() as Array<{
        id: number;
        project_id: number;
        from_email: string;
        paused_at: string;
        pause_reason: string;
        pause_detail: string;
      }>;

      for (const m of pausedMailboxes) {
        if (!db.open) break;
        const label = m.from_email || `Mailbox #${m.id}`;
        const summary = m.pause_detail
          ? `Mailbox paused automatically: ${label} (${m.pause_detail})`
          : `Mailbox paused automatically: ${label}`;
        sent += await fireEvent({
          projectId: m.project_id,
          event: 'mailbox_paused',
          dedupeKey: `mailbox_paused:${m.id}:${m.paused_at}`,
          stamp,
          bellFn: () => notifyProject(db, m.project_id, 'mailbox_paused', summary),
          webhookInput: {
            text: summary,
            ...(origin ? { link: `${origin}/#settings?section=mailboxes` } : {}),
            details: {
              mailbox_id: m.id,
              pause_reason: m.pause_reason,
              ...(m.pause_detail ? { detail: m.pause_detail } : {}),
            },
          },
        });
      }

      // 5. Booked call starting in 15 minutes (bell ONLY to the call's owner)
      const calls = db
        .prepare(
          `SELECT c.id, c.project_id, c.lead_id, c.scheduled_at, c.channel, c.caller_id, l.name AS lead_name
           FROM sales_calls c
           JOIN leads l ON l.id = c.lead_id AND l.project_id = c.project_id
           JOIN projects p ON p.id = c.project_id
           WHERE p.archived_at IS NULL
             AND l.archived_at IS NULL
             AND c.status = 'SCHEDULED'`,
        )
        .all() as Array<{
        id: number;
        project_id: number;
        lead_id: number;
        scheduled_at: string;
        channel: string;
        caller_id: number;
        lead_name: string;
      }>;

      for (const c of calls) {
        if (!db.open) break;
        const scheduledMs = Date.parse(c.scheduled_at);
        if (!Number.isFinite(scheduledMs)) continue;
        const diffMs = scheduledMs - nowMs;
        if (diffMs < 0 || diffMs > CALL_STARTING_WINDOW_MS) continue;
        const minsLeft = Math.max(1, Math.ceil(diffMs / 60_000));
        const unit = minsLeft === 1 ? 'minute' : 'minutes';
        const text = `${c.lead_name}: booked call starts in ${minsLeft} ${unit}`;
        sent += await fireEvent({
          projectId: c.project_id,
          event: 'call_starting',
          dedupeKey: `call_starting:${c.id}:${c.scheduled_at}`,
          stamp,
          bellFn: () => notifyLead(db, c.project_id, c.lead_id, 'call', text, c.caller_id),
          webhookInput: {
            text,
            lead_id: c.lead_id,
            lead_name: c.lead_name,
            link: leadUrl(c.project_id, c.lead_id),
            details: {
              call_id: c.id,
              channel: c.channel,
              scheduled_at: c.scheduled_at,
            },
          },
        });
      }

      // 6. BDA callback due now (only during working hours)
      if (inWorkingHours(stamp, hours)) {
        const callbacks = db
          .prepare(
            `SELECT l.id AS lead_id, l.project_id, l.name AS lead_name, l.assigned_to,
                    c.id AS call_log_id, c.outcome, c.next_action_at
             FROM leads l
             JOIN projects p ON p.id = l.project_id
             JOIN accounts a ON a.id = l.assigned_to AND a.active = 1 AND a.removed_at IS NULL
             JOIN call_logs c ON c.id = ${latestCallSql}
             WHERE p.archived_at IS NULL
               AND l.archived_at IS NULL
               AND l.assigned_to IS NOT NULL
               AND c.outcome IN ('CALLBACK', 'FOLLOW_UP')
               AND c.next_action_at IS NOT NULL
               AND c.next_action_at <= ?
               AND NOT EXISTS (
                 SELECT 1 FROM sales_handoffs h
                 WHERE h.project_id = l.project_id AND h.lead_id = l.id
               )`,
          )
          .all(today) as Array<{
          lead_id: number;
          project_id: number;
          lead_name: string;
          assigned_to: number;
          call_log_id: number;
          outcome: string;
          next_action_at: string;
        }>;

        for (const cb of callbacks) {
          if (!db.open) break;
          const text = `${cb.lead_name}: callback due (${cb.next_action_at})`;
          sent += await fireEvent({
            projectId: cb.project_id,
            event: 'callback_due',
            dedupeKey: `callback_due:${cb.call_log_id}`,
            stamp,
            bellFn: () =>
              notifyLead(db, cb.project_id, cb.lead_id, 'call', text, cb.assigned_to),
            webhookInput: {
              text,
              lead_id: cb.lead_id,
              lead_name: cb.lead_name,
              link: leadUrl(cb.project_id, cb.lead_id),
              details: {
                call_log_id: cb.call_log_id,
                outcome: cb.outcome,
                next_action_at: cb.next_action_at,
              },
            },
          });
        }
      }

      return { sent };
    } finally {
      running = false;
    }
  }

  function resume() {
    const run = () =>
      void tick().catch(() => console.error('[reminders] Alert scheduler failed.'));
    const timer = setInterval(() => (db.open ? run() : clearInterval(timer)), 60_000);
    timer.unref();
    return timer;
  }

  return { tick, resume };
}
