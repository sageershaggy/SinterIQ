import { setImmediate as yieldToRequests } from 'node:timers/promises';
import type { SendingCheck } from '../shared/mailbox';
import { wallClockPartsInZone } from '../shared/sales';
import { getQualifyThreshold } from './check-decision';
import type { DB } from './database';
import { addressProof, copiedReplySubject, messageProblem } from './send-gate';
import { readSendingPolicy, todayInWorkspaceTimeZone } from './sending-policy';

// The same bounded read supplies both checks on sent mail. No message content is retained.
export const checkQueries = {
  sent: `SELECT m.id,m.project_id,m.lead_id,m.subject,m.body,m.created_at,m.to_email,
    d.address_confirmed,l.website,i.subject original_subject
    FROM email_messages m JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
    LEFT JOIN email_deliveries d ON d.message_id=m.id AND d.project_id=m.project_id AND d.lead_id=m.lead_id
    LEFT JOIN incoming_messages i ON i.project_id=m.project_id AND i.lead_id=m.lead_id AND i.id=d.reply_to_message_id
    WHERE m.status='SENT' AND m.created_at>? AND m.created_at<=? AND (m.created_at,m.id)>(?,?)
    ORDER BY m.created_at,m.id LIMIT 32`,
  recent: `SELECT count(*) total,count(*) FILTER (WHERE status='FAILED') failed,max(id) latest
    FROM email_deliveries WHERE status IN ('FAILED','UNKNOWN') AND started_at>? AND started_at<=?`,
  open: `SELECT count(*) total,max(id) latest FROM email_deliveries WHERE status='UNKNOWN'`,
  qualified: `SELECT count(DISTINCT e.lead_id) FROM lead_status_events e
    JOIN leads l ON l.project_id=e.project_id AND l.id=e.lead_id
    WHERE e.to_status='QUALIFIED' AND e.cause='person' AND e.created_at>? AND e.created_at<=?
    AND l.score<?`,
};

export function latestSendingCheck(db: DB) {
  return db
    .prepare(
      `SELECT checked_at,placeholders,failed,uncertain,open,unconfirmed,below_score,threshold
    FROM sending_checks ORDER BY id DESC LIMIT 1`,
    )
    .get() as SendingCheck | undefined;
}

export async function runSendingCheck(db: DB, time: number) {
  const since = time - 86_400_000;
  const start = new Date(since).toISOString(),
    end = new Date(time).toISOString();
  const day = todayInWorkspaceTimeZone(time, readSendingPolicy(db).timezone);
  let placeholders = 0,
    unconfirmed = 0,
    lastPlaceholder = 0,
    lastUnconfirmed = 0;
  let cursor = start,
    id = 0;
  const sent = db.prepare(checkQueries.sent);
  for (;;) {
    await yieldToRequests();
    if (!db.open) return;
    const batch = sent.all(start, end, cursor, id) as Array<{
      id: number;
      project_id: number;
      lead_id: number;
      subject: string;
      body: string;
      created_at: string;
      to_email: string;
      address_confirmed: number | null;
      website: string;
      original_subject: string | null;
    }>;
    if (!batch.length) break;
    for (const m of batch) {
      cursor = m.created_at;
      id = m.id;
      if (
        messageProblem(m.subject, m.body, '', '', copiedReplySubject(m.subject, m.original_subject))
      ) {
        placeholders++;
        lastPlaceholder = Math.max(lastPlaceholder, id);
      }
      const company = { project_id: m.project_id, id: m.lead_id, website: m.website };
      if (!(
        m.address_confirmed ?? addressProof(db, company, undefined, m.created_at)(m.to_email)
      )) {
        unconfirmed++;
        lastUnconfirmed = Math.max(lastUnconfirmed, id);
      }
    }
  }
  const recent = db.prepare(checkQueries.recent).get(since, time) as {
    total: number;
    failed: number;
    latest: number | null;
  };
  const open = db.prepare(checkQueries.open).get() as { total: number; latest: number | null };
  const lastFault = Math.max(recent.latest ?? 0, open.latest ?? 0);
  const threshold = getQualifyThreshold(db);
  const below = db.prepare(checkQueries.qualified).pluck().get(start, end, threshold) as number;
  const uncertain = recent.total - recent.failed;
  db.transaction(() => {
    const prev = db.prepare('SELECT * FROM sending_checks ORDER BY id DESC LIMIT 1').get() as
      | {
          notified_day: string;
          last_placeholder: number;
          last_fault: number;
          last_unconfirmed: number;
        }
      | undefined;
    let notified = prev?.notified_day ?? '';
    const fresh =
      lastPlaceholder > (prev?.last_placeholder ?? 0) ||
      lastFault > (prev?.last_fault ?? 0) ||
      lastUnconfirmed > (prev?.last_unconfirmed ?? 0);
    if (fresh && notified !== day) {
      // Workspace alerts use one active project for the existing project bell and deletion cascade.
      const title = `Workspace email check · ${day} · ${placeholders} with placeholders, ${recent.failed} failed, ${uncertain} uncertain (${open.total} still open), ${unconfirmed} unconfirmed addresses. ${below} qualified below ${threshold} (info).`;
      const result = db
        .prepare(
          `INSERT INTO project_notifications(account_id,project_id,kind,title,created_at)
        SELECT a.id,p.id,'sending_check',?,? FROM accounts a
        CROSS JOIN (SELECT id FROM projects WHERE archived_at IS NULL ORDER BY id LIMIT 1) p
        WHERE a.role='admin' AND a.active=1 AND a.removed_at IS NULL`,
        )
        .run(title, end);
      if (result.changes) notified = day;
    }
    db.prepare(
      `INSERT INTO sending_checks(checked_at,notified_day,placeholders,failed,uncertain,open,
      unconfirmed,below_score,threshold,last_placeholder,last_fault,last_unconfirmed)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      time,
      notified,
      placeholders,
      recent.failed,
      uncertain,
      open.total,
      unconfirmed,
      below,
      threshold,
      lastPlaceholder,
      lastFault,
      lastUnconfirmed,
    );
    db.prepare(
      'DELETE FROM sending_checks WHERE id <= (SELECT id FROM sending_checks ORDER BY id DESC LIMIT 1 OFFSET 30)',
    ).run();
  }).immediate();
}

export function startSendingChecks(db: DB, clock: () => number) {
  let lastNight = '',
    running = false;
  async function tick(startup = false) {
    if (!db.open || running) return;
    running = true;
    try {
      const time = clock(),
        zone = readSendingPolicy(db).timezone;
      const day = todayInWorkspaceTimeZone(time, zone);
      const night = wallClockPartsInZone(time, zone).hour >= 21;
      if (!startup && (!night || day === lastNight)) return;
      await runSendingCheck(db, time);
      if (night) lastNight = day;
    } catch {
      console.error('[mail] Workspace email check could not finish.');
    } finally {
      running = false;
    }
  }
  setTimeout(() => void tick(true), 5000).unref();
  const timer = setInterval(() => {
    if (!db.open) clearInterval(timer);
    else void tick();
  }, 60_000);
  timer.unref();
}
