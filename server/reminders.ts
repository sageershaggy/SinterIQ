import type { DB, Secrets } from './database';
import {
  dispatchProjectAlert,
  readAlertPreferences,
  type DispatchAlertInput,
  type SendWebhook,
} from './alerts';
import { latestCallSql } from './calls';
import { notifyProjectAccount } from './notifications';
import { readWorkingHours } from './sales';
import { stageSql } from './stage-sql';
import { notifyLead } from './workspace';
import {
  calendarDayInWorkingHours,
  inWorkingHours,
  overdueLabel,
  waitLabel,
  workingMinutesBetween,
  zonedWallClockToUtcMs,
} from '../shared/sales';

type ProjectWebhookEvent = 'handoff_waiting' | 'deal_won' | 'deal_lost' | 'mailbox_paused';
type OwnerOnlyEvent = 'call_starting' | 'callback_due';
type ReminderEvent = ProjectWebhookEvent | OwnerOnlyEvent;

const CALL_STARTING_WINDOW_MS = 15 * 60_000;
const MAX_WEBHOOK_ATTEMPTS = 5;

function callbackDueUtcMs(dateStr: string, timeZone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return zonedWallClockToUtcMs(year, month, day, 9, 0, timeZone);
}

/**
 * Single scheduler tick for workspace bell notifications and project alert webhooks:
 * - Project events (bell + optional webhook, zero contact data in webhook payloads):
 *   - Sales hand-off waiting > 2 working hours (or configured answer target) -> Managers + project Sales
 *   - Deal marked Won -> Managers
 *   - Deal marked Lost -> Managers
 *   - Mailbox paused automatically -> Managers
 * - Owner-only events (owner's bell ONLY, never webhooks):
 *   - Booked call starting within 15 minutes (also triggered immediately on booking when < 15 min ahead)
 *   - BDA callback due at 09:00 in working hours on its due date
 *
 * Uses durable `alert_deliveries` keyed by (event, object_key, recipient_key) with separate bell
 * and webhook delivery states so restarts, double ticks and failed webhooks neither lose nor repeat alerts.
 * Skips archived projects and removed/inactive accounts.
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

  const leadUrl = (projectId: number, leadId: number) =>
    origin ? `${origin}/#projects/${projectId}/leads/${leadId}` : undefined;

  const activeManagers = (): number[] =>
    (
      db
        .prepare("SELECT id FROM accounts WHERE role='admin' AND active=1 AND removed_at IS NULL ORDER BY id")
        .pluck()
        .all() as number[]
    );

  const activeProjectSales = (projectId: number): number[] =>
    (
      db
        .prepare(
          `SELECT a.id FROM accounts a
           JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
           WHERE a.role='sales' AND a.active=1 AND a.removed_at IS NULL
           ORDER BY a.id`,
        )
        .pluck()
        .all(projectId) as number[]
    );

  const isActiveReachableAccount = (projectId: number, accountId: number): boolean =>
    Boolean(
      db
        .prepare(
          `SELECT 1 FROM accounts a
           WHERE a.id = ? AND a.active = 1 AND a.removed_at IS NULL
             AND (a.role = 'admin' OR EXISTS (
               SELECT 1 FROM project_members m WHERE m.project_id = ? AND m.account_id = a.id
             ))`,
        )
        .get(accountId, projectId),
    );

  function deliverBell(params: {
    projectId: number;
    event: ReminderEvent;
    objectKey: string;
    accountId: number;
    stamp: string;
    send: () => void;
  }): boolean {
    const recipientKey = `account:${params.accountId}`;
    return db.transaction(() => {
      const existing = db
        .prepare(
          'SELECT bell_status FROM alert_deliveries WHERE event=? AND object_key=? AND recipient_key=?',
        )
        .get(params.event, params.objectKey, recipientKey) as { bell_status: string } | undefined;
      if (existing?.bell_status === 'SENT') return false;
      db.prepare(
        `INSERT INTO alert_deliveries
          (project_id, event, object_key, recipient_key, bell_status, bell_sent_at, webhook_status, updated_at)
         VALUES (?, ?, ?, ?, 'SENT', ?, 'SKIPPED', ?)
         ON CONFLICT(event, object_key, recipient_key) DO UPDATE SET
           bell_status='SENT', bell_sent_at=excluded.bell_sent_at, updated_at=excluded.updated_at`,
      ).run(
        params.projectId,
        params.event,
        params.objectKey,
        recipientKey,
        params.stamp,
        params.stamp,
      );
      params.send();
      return true;
    })();
  }

  async function deliverWebhook(params: {
    projectId: number;
    event: ProjectWebhookEvent;
    objectKey: string;
    stamp: string;
    webhookInput: DispatchAlertInput;
  }): Promise<boolean> {
    const recipientKey = `webhook:${params.projectId}`;
    const claimed = db.transaction(() => {
      const existing = db
        .prepare(
          'SELECT webhook_status, webhook_attempts FROM alert_deliveries WHERE event=? AND object_key=? AND recipient_key=?',
        )
        .get(params.event, params.objectKey, recipientKey) as
        | { webhook_status: string; webhook_attempts: number }
        | undefined;
      if (existing?.webhook_status === 'SENT') return false;
      if (
        existing?.webhook_status === 'FAILED' &&
        existing.webhook_attempts >= MAX_WEBHOOK_ATTEMPTS
      ) {
        return false;
      }
      db.prepare(
        `INSERT INTO alert_deliveries
          (project_id, event, object_key, recipient_key, bell_status, webhook_status, webhook_attempts, updated_at)
         VALUES (?, ?, ?, ?, 'SKIPPED', 'PENDING', 1, ?)
         ON CONFLICT(event, object_key, recipient_key) DO UPDATE SET
           webhook_status='PENDING',
           webhook_attempts=alert_deliveries.webhook_attempts + 1,
           updated_at=excluded.updated_at`,
      ).run(params.projectId, params.event, params.objectKey, recipientKey, params.stamp);
      return true;
    })();
    if (!claimed) return false;

    const ok = await dispatchProjectAlert(
      db,
      secrets,
      params.projectId,
      params.event,
      params.webhookInput,
      sendWebhook,
    );
    if (db.open) {
      const doneAt = new Date(clock()).toISOString();
      if (ok) {
        db.prepare(
          `UPDATE alert_deliveries
           SET webhook_status='SENT', webhook_sent_at=?, webhook_last_error='', updated_at=?
           WHERE event=? AND object_key=? AND recipient_key=?`,
        ).run(doneAt, doneAt, params.event, params.objectKey, recipientKey);
      } else {
        const lastErr =
          (
            db
              .prepare('SELECT last_error FROM project_alert_webhooks WHERE project_id=?')
              .get(params.projectId) as { last_error: string } | undefined
          )?.last_error ?? 'Webhook delivery failed.';
        db.prepare(
          `UPDATE alert_deliveries
           SET webhook_status='FAILED', webhook_last_error=?, updated_at=?
           WHERE event=? AND object_key=? AND recipient_key=?`,
        ).run(lastErr, doneAt, params.event, params.objectKey, recipientKey);
      }
    }
    return ok;
  }

  async function fireProjectEvent(params: {
    projectId: number;
    event: ProjectWebhookEvent;
    objectKey: string;
    stamp: string;
    bellRecipients: number[];
    bellForAccount: (accountId: number) => void;
    webhookInput: DispatchAlertInput;
  }): Promise<number> {
    const prefs = readAlertPreferences(db, params.projectId);
    const bellOn = Boolean(prefs[`bell_${params.event}`]);
    const webhookOn =
      Boolean(prefs.enabled) && Boolean(prefs.webhook_url) && Boolean(prefs[`on_${params.event}`]);
    let count = 0;

    if (bellOn) {
      const uniqueRecipients = [...new Set(params.bellRecipients)];
      for (const accountId of uniqueRecipients) {
        if (
          deliverBell({
            projectId: params.projectId,
            event: params.event,
            objectKey: params.objectKey,
            accountId,
            stamp: params.stamp,
            send: () => params.bellForAccount(accountId),
          })
        ) {
          count++;
        }
      }
    }

    if (webhookOn) {
      const ok = await deliverWebhook({
        projectId: params.projectId,
        event: params.event,
        objectKey: params.objectKey,
        stamp: params.stamp,
        webhookInput: params.webhookInput,
      });
      if (ok) count++;
    }

    return count;
  }

  function alertSingleCallIfSoon(
    c: {
      id: number;
      project_id: number;
      lead_id: number;
      scheduled_at: string;
      caller_id: number;
      lead_name: string;
    },
    nowMs: number,
    stamp: string,
  ): number {
    const scheduledMs = Date.parse(c.scheduled_at);
    if (!Number.isFinite(scheduledMs)) return 0;
    const diffMs = scheduledMs - nowMs;
    if (diffMs < 0 || diffMs > CALL_STARTING_WINDOW_MS) return 0;
    if (!isActiveReachableAccount(c.project_id, c.caller_id)) return 0;

    const prefs = readAlertPreferences(db, c.project_id);
    if (!prefs.bell_call_starting) return 0;

    const minsLeft = Math.max(1, Math.ceil(diffMs / 60_000));
    const unit = minsLeft === 1 ? 'minute' : 'minutes';
    const text = `${c.lead_name}: booked call starts in ${minsLeft} ${unit}`;
    const sent = deliverBell({
      projectId: c.project_id,
      event: 'call_starting',
      objectKey: `call:${c.id}:${c.scheduled_at}`,
      accountId: c.caller_id,
      stamp,
      send: () => notifyLead(db, c.project_id, c.lead_id, 'call', text, c.caller_id),
    });
    return sent ? 1 : 0;
  }

  /**
   * Checks a newly booked call immediately so a call booked less than 15 minutes ahead alerts the
   * owner at booking time (and is deduplicated against subsequent scheduler ticks).
   */
  function alertCallIfSoon(callId: number): number {
    if (!db.open) return 0;
    const row = db
      .prepare(
        `SELECT c.id, c.project_id, c.lead_id, c.scheduled_at, c.caller_id, l.name AS lead_name
         FROM sales_calls c
         JOIN leads l ON l.id = c.lead_id AND l.project_id = c.project_id
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ? AND p.archived_at IS NULL AND l.archived_at IS NULL AND c.status = 'SCHEDULED'`,
      )
      .get(callId) as
      | {
          id: number;
          project_id: number;
          lead_id: number;
          scheduled_at: string;
          caller_id: number;
          lead_name: string;
        }
      | undefined;
    if (!row) return 0;
    const nowMs = clock();
    return alertSingleCallIfSoon(row, nowMs, new Date(nowMs).toISOString());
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
      const managers = activeManagers();

      // 1. Sales hand-off waiting > 2 working hours (or configured threshold) with no owner action.
      // Bell -> Managers + project Sales; webhook -> if ticked.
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
               SELECT 1 FROM opportunities d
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
        const bellRecipients = [...managers, ...activeProjectSales(h.project_id)];
        sent += await fireProjectEvent({
          projectId: h.project_id,
          event: 'handoff_waiting',
          objectKey: `handoff:${h.id}`,
          stamp,
          bellRecipients,
          bellForAccount: (accountId) =>
            notifyLead(
              db,
              h.project_id,
              h.lead_id,
              'sales',
              `${h.lead_name}: Sales hand-off waiting (${thresholdText})`,
              accountId,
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

      // 2 & 3. Deal marked Won / Lost. Bell -> Managers only; webhook -> if ticked.
      const deals = db
        .prepare(
          `SELECT d.id, d.project_id, d.lead_id, d.legacy_deal_id, d.stage AS outcome, d.plan, d.lost_reason, l.name AS lead_name
           FROM opportunities d
           JOIN leads l ON l.id = d.lead_id AND l.project_id = d.project_id
           JOIN projects p ON p.id = d.project_id
           WHERE p.archived_at IS NULL
             AND l.archived_at IS NULL
             AND d.closed_at IS NOT NULL AND d.stage IN ('WON', 'LOST')`,
        )
        .all() as Array<{
        id: number;
        project_id: number;
        lead_id: number;
        legacy_deal_id: number | null;
        outcome: 'WON' | 'LOST';
        plan: string;
        lost_reason: string;
        lead_name: string;
      }>;

      for (const d of deals) {
        if (!db.open) break;
        const event: ProjectWebhookEvent = d.outcome === 'WON' ? 'deal_won' : 'deal_lost';
        const verb = d.outcome === 'WON' ? 'Won' : 'Lost';
        sent += await fireProjectEvent({
          projectId: d.project_id,
          event,
          // Keep the delivery key for migrated closures. New opportunities have their own ID space.
          objectKey: d.legacy_deal_id === null
            ? `opportunity:${d.id}:${d.outcome}`
            : `deal:${d.legacy_deal_id}:${d.outcome}`,
          stamp,
          bellRecipients: managers,
          bellForAccount: (accountId) =>
            notifyLead(
              db,
              d.project_id,
              d.lead_id,
              'sales',
              `${d.lead_name}: deal marked ${verb}`,
              accountId,
            ),
          webhookInput: {
            text: `${d.lead_name}: deal marked ${verb}`,
            lead_id: d.lead_id,
            lead_name: d.lead_name,
            link: leadUrl(d.project_id, d.lead_id),
            details: {
              deal_id: d.legacy_deal_id ?? d.id,
              opportunity_id: d.id,
              outcome: d.outcome,
              ...(d.outcome === 'WON' && d.plan ? { plan: d.plan } : {}),
              ...(d.outcome === 'LOST' && d.lost_reason ? { lost_reason: d.lost_reason } : {}),
            },
          },
        });
      }

      // 4. Mailbox paused automatically (excludes manual pauses). Bell -> Managers only; webhook -> if ticked.
      const pausedMailboxes = db
        .prepare(
          `SELECT m.id, m.project_id, m.from_name, m.paused_at, m.pause_reason, m.pause_detail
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
        from_name: string;
        paused_at: string;
        pause_reason: string;
        pause_detail: string;
      }>;

      for (const m of pausedMailboxes) {
        if (!db.open) break;
        const label = m.from_name ? `${m.from_name} (mailbox #${m.id})` : `Mailbox #${m.id}`;
        const summary = m.pause_detail
          ? `Mailbox paused automatically: ${label} (${m.pause_detail})`
          : `Mailbox paused automatically: ${label}`;
        sent += await fireProjectEvent({
          projectId: m.project_id,
          event: 'mailbox_paused',
          objectKey: `mailbox:${m.id}:${m.paused_at}`,
          stamp,
          bellRecipients: managers,
          bellForAccount: (accountId) =>
            notifyProjectAccount(db, m.project_id, accountId, 'mailbox_paused', summary),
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

      // 5. Booked call starting in 15 minutes (owner's bell ONLY, never webhook).
      const calls = db
        .prepare(
          `SELECT c.id, c.project_id, c.lead_id, c.scheduled_at, c.caller_id, l.name AS lead_name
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
        caller_id: number;
        lead_name: string;
      }>;

      for (const c of calls) {
        if (!db.open) break;
        sent += alertSingleCallIfSoon(c, nowMs, stamp);
      }

      // 6. BDA callback due at 09:00 in working hours on its date (owner's bell ONLY, never webhook).
      if (inWorkingHours(stamp, hours)) {
        const callbacks = db
          .prepare(
            `SELECT l.id AS lead_id, l.project_id, l.name AS lead_name, l.assigned_to,
                    c.id AS call_log_id, c.next_action_at
             FROM leads l
             JOIN projects p ON p.id = l.project_id
             JOIN accounts a ON a.id = l.assigned_to AND a.active = 1 AND a.removed_at IS NULL
             JOIN call_logs c ON c.id = ${latestCallSql}
             WHERE p.archived_at IS NULL
               AND l.archived_at IS NULL
               AND l.assigned_to IS NOT NULL
               AND (a.role = 'admin' OR EXISTS (
                 SELECT 1 FROM project_members m WHERE m.project_id = l.project_id AND m.account_id = a.id
               ))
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
          next_action_at: string;
        }>;

        for (const cb of callbacks) {
          if (!db.open) break;
          const dueMs = callbackDueUtcMs(cb.next_action_at, hours.time_zone);
          if (dueMs === null || nowMs < dueMs) continue;
          const prefs = readAlertPreferences(db, cb.project_id);
          if (!prefs.bell_callback_due) continue;
          const text = `${cb.lead_name}: callback due (${cb.next_action_at})`;
          const ok = deliverBell({
            projectId: cb.project_id,
            event: 'callback_due',
            objectKey: `callback:${cb.call_log_id}`,
            accountId: cb.assigned_to,
            stamp,
            send: () => notifyLead(db, cb.project_id, cb.lead_id, 'call', text, cb.assigned_to),
          });
          if (ok) sent++;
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

  return { tick, alertCallIfSoon, resume };
}
