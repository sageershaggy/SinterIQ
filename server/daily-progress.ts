import type { Express } from 'express';
import { adminOnly } from './auth';
import type { DB } from './database';
import { isMailboxUsable } from './mailbox-pick';
import { readWorkingHours } from './sales';
import { effectiveCap, readSendingPolicy, type SendingPolicy } from './sending-policy';
import { HttpError } from './validation';
import { calendarDayPartsInTimeZone, dayStartIsoInTimeZone } from '../shared/lead-filters';
import { parsePolicyTimeZone } from '../shared/sending-policy';
import type {
  AdminDailyProgress,
  AdminDailyProgressRow,
  DailyProgressState,
  MyDailyProgress,
} from '../shared/daily-progress';

interface MailboxCapacityRow {
  owner_id: number;
  active: number;
  smtp_host: string;
  from_email: string;
  smtp_password: string;
  imap_enabled: number;
  imap_last_error: string;
  daily_cap: number;
  warmup_started_on: string;
  restart_level: number | null;
  paused_at: string | null;
  cooldown_until: string | null;
  spf_status: string;
  dkim_status: string;
  dmarc_status: string;
}

interface MailboxSummary {
  capacity: number;
  mailboxes_ready: number;
  mailboxes_paused: number;
}

const mailboxCapacityCols = `owner_id, active, smtp_host, from_email, smtp_password,
  imap_enabled, imap_last_error, daily_cap, warmup_started_on, restart_level,
  paused_at, cooldown_until, spf_status, dkim_status, dmarc_status`;

function workspaceDayContext(db: DB, nowMs: number) {
  const policy = readSendingPolicy(db);
  const parsedTz = parsePolicyTimeZone(policy.timezone);
  const { year, month, day } = calendarDayPartsInTimeZone(nowMs, parsedTz);
  const date =
    String(year).padStart(4, '0') +
    '-' +
    String(month).padStart(2, '0') +
    '-' +
    String(day).padStart(2, '0');
  const fromIso = dayStartIsoInTimeZone(year, month, day, parsedTz, 0);
  const toIso = dayStartIsoInTimeZone(year, month, day, parsedTz, 1);
  const jsDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const isoWeekday = jsDay === 0 ? 7 : jsDay;
  const workingHours = readWorkingHours(db);
  const workingDay = workingHours.days.includes(isoWeekday);
  return { policy, date, fromIso, toIso, workingDay };
}

function accumulateMailbox(
  summary: MailboxSummary,
  row: MailboxCapacityRow,
  policy: SendingPolicy,
  nowMs: number,
) {
  if (!row.active) return;
  if (row.paused_at !== null) {
    summary.mailboxes_paused += 1;
    return;
  }
  if (isMailboxUsable(row)) {
    summary.mailboxes_ready += 1;
    summary.capacity += effectiveCap(row, policy, nowMs);
  }
}

/** Daily outreach email progress and own-mailbox capacity for one account. */
export function myDailyProgress(db: DB, accountId: number, nowMs = Date.now()): MyDailyProgress {
  const { policy, date, fromIso, toIso, workingDay } = workspaceDayContext(db, nowMs);

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS sent FROM email_messages
       WHERE sent_by_account_id=? AND status='SENT' AND kind='outreach'
         AND created_at>=? AND created_at<?`,
    )
    .get(accountId, fromIso, toIso) as { sent: number };
  const emailsSent = countRow.sent;

  const mailboxes = db
    .prepare(
      `SELECT ${mailboxCapacityCols} FROM mailboxes
       WHERE owner_id=? AND active=1`,
    )
    .all(accountId) as MailboxCapacityRow[];

  const summary: MailboxSummary = { capacity: 0, mailboxes_ready: 0, mailboxes_paused: 0 };
  for (const mb of mailboxes) {
    accumulateMailbox(summary, mb, policy, nowMs);
  }

  const target = workingDay ? policy.email_target : null;
  const range = workingDay ? { min: policy.email_range.min, max: policy.email_range.max } : null;
  const state: DailyProgressState | null =
    workingDay && range ? (emailsSent >= range.min ? 'done' : 'behind') : null;
  const shortfall = target !== null ? Math.max(0, target - summary.capacity) : 0;

  return {
    date,
    timezone: policy.timezone,
    working_day: workingDay,
    emails_sent: emailsSent,
    target,
    range,
    state,
    capacity: summary.capacity,
    mailboxes_ready: summary.mailboxes_ready,
    mailboxes_paused: summary.mailboxes_paused,
    shortfall,
  };
}

/**
 * Daily outreach email progress and own-mailbox capacity for every active BDA (`researcher`).
 * Uses one grouped SQL statement for sent counts and one for owned mailboxes (no per-person loop).
 */
export function adminDailyProgress(db: DB, nowMs = Date.now()): AdminDailyProgress {
  const { policy, date, fromIso, toIso, workingDay } = workspaceDayContext(db, nowMs);

  const accounts = db
    .prepare(
      `SELECT id, name FROM accounts
       WHERE role='researcher' AND active=1 AND removed_at IS NULL
       ORDER BY name COLLATE NOCASE, id`,
    )
    .all() as Array<{ id: number; name: string }>;

  const sentRows = db
    .prepare(
      `SELECT sent_by_account_id, COUNT(*) AS sent FROM email_messages
       WHERE sent_by_account_id IS NOT NULL AND status='SENT' AND kind='outreach'
         AND created_at>=? AND created_at<?
       GROUP BY sent_by_account_id`,
    )
    .all(fromIso, toIso) as Array<{ sent_by_account_id: number; sent: number }>;
  const sentByAccount = new Map(sentRows.map((row) => [row.sent_by_account_id, row.sent]));

  const mailboxes = db
    .prepare(
      `SELECT ${mailboxCapacityCols} FROM mailboxes
       WHERE owner_id IS NOT NULL AND active=1`,
    )
    .all() as MailboxCapacityRow[];
  const summaryByAccount = new Map<number, MailboxSummary>();
  for (const mb of mailboxes) {
    let summary = summaryByAccount.get(mb.owner_id);
    if (!summary) {
      summary = { capacity: 0, mailboxes_ready: 0, mailboxes_paused: 0 };
      summaryByAccount.set(mb.owner_id, summary);
    }
    accumulateMailbox(summary, mb, policy, nowMs);
  }

  const target = workingDay ? policy.email_target : null;
  const range = workingDay ? { min: policy.email_range.min, max: policy.email_range.max } : null;

  const rows: AdminDailyProgressRow[] = accounts.map((account) => {
    const summary = summaryByAccount.get(account.id) ?? {
      capacity: 0,
      mailboxes_ready: 0,
      mailboxes_paused: 0,
    };
    return {
      account_id: account.id,
      name: account.name,
      emails_sent: sentByAccount.get(account.id) ?? 0,
      capacity: summary.capacity,
      mailboxes_ready: summary.mailboxes_ready,
      mailboxes_paused: summary.mailboxes_paused,
      shortfall: target !== null ? Math.max(0, target - summary.capacity) : 0,
    };
  });

  return {
    date,
    timezone: policy.timezone,
    working_day: workingDay,
    target,
    range,
    rows,
  };
}

export function installDailyProgress(
  app: Express,
  deps: { db: DB; clock?: () => number },
) {
  const { db } = deps;
  const clock = deps.clock ?? Date.now;

  app.get('/api/me/daily-progress', (req, res) => {
    if (req.user.role === 'sales') {
      throw new HttpError(403, 'Sales cannot view daily email progress.');
    }
    res.json(myDailyProgress(db, req.user.id, clock()));
  });

  app.get('/api/admin/daily-progress', adminOnly, (_req, res) => {
    res.json(adminDailyProgress(db, clock()));
  });
}
