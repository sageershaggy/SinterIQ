import type { DB } from './database';
import { HttpError, calendarDay } from './validation';
import {
  calendarDayPartsInTimeZone,
  parseTimeZone,
  type ParsedTimeZone,
} from '../shared/lead-filters';

export const AUDIT_RESERVATION_TTL_MS = 15 * 60_000;
export const AUDIT_WEEKLY_CAP_MIN = 0;
export const AUDIT_WEEKLY_CAP_MAX = 100;
export const AUDIT_NOTE_MAX_LENGTH = 500;

export type AuditChannel = 'VIDEO_EMAIL' | 'MANUAL';
export type AuditStatus = 'RESERVED' | 'SENT';
export type AuditTimeZoneInput = string | number | ParsedTimeZone;

export interface LeadAudit {
  id: number;
  project_id: number;
  lead_id: number;
  channel: AuditChannel;
  status: AuditStatus;
  video_id: number | null;
  message_id: number | null;
  note: string;
  sent_by_id: number;
  sent_by: string;
  created_at: string;
  sent_at: string | null;
  week_start: string;
  voided_at: string | null;
  voided_by: string | null;
}

export interface WeekAuditItem extends LeadAudit {
  lead_name: string;
  project_name: string;
}

export interface AuditUsageSummary {
  week_start: string;
  cap: number;
  used: number;
  remaining: number;
}

export interface AuditUsageSummaryOptions {
  weekStart: string;
  cap: number;
  nowMs?: number;
  reservationTtlMs?: number;
}

export interface ListWeekAuditsOptions {
  weekStart: string;
  nowMs?: number;
  reservationTtlMs?: number;
  projectIds?: readonly number[];
}

export interface WeekAuditsSummaryOptions extends AuditUsageSummaryOptions {
  projectIds?: readonly number[];
}

export interface WeekAuditsSummary extends AuditUsageSummary {
  items: WeekAuditItem[];
}

export interface ReserveAuditInput {
  projectId: number;
  leadId: number;
  channel: AuditChannel;
  videoId?: number | null;
  note?: string;
  sentById: number;
  sentBy: string;
  cap: number;
  timeZone: AuditTimeZoneInput;
  nowMs?: number;
  reservationTtlMs?: number;
}

export interface ReserveAuditResult {
  audit: LeadAudit;
  usage: AuditUsageSummary;
}

export interface FinishAuditInput {
  projectId: number;
  leadId: number;
  auditId: number;
  messageId?: number | null;
  nowMs?: number;
}

export interface ReleaseAuditInput {
  projectId: number;
  leadId: number;
  auditId: number;
}

export interface RecordManualAuditInput {
  projectId: number;
  leadId: number;
  note?: string;
  sentById: number;
  sentBy: string;
  cap: number;
  timeZone: AuditTimeZoneInput;
  nowMs?: number;
  reservationTtlMs?: number;
}

export interface RecordManualAuditResult {
  created: boolean;
  audit: LeadAudit;
  usage: AuditUsageSummary;
}

export interface VoidAuditInput {
  projectId: number;
  leadId: number;
  auditId?: number;
  voidedBy: string;
  nowMs?: number;
}

function resolveTimeZone(timeZone: AuditTimeZoneInput): ParsedTimeZone {
  if (typeof timeZone === 'object' && timeZone !== null) {
    const parsed =
      timeZone.kind === 'offset'
        ? parseTimeZone(timeZone.minutes)
        : timeZone.kind === 'iana'
          ? parseTimeZone(timeZone.zone)
          : null;
    if (!parsed) throw new HttpError(400, 'Invalid time zone.');
    return parsed;
  }
  const parsed = parseTimeZone(timeZone);
  if (!parsed) throw new HttpError(400, 'Invalid time zone.');
  return parsed;
}

function validateTimestamp(nowMs: unknown): number {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new HttpError(400, 'Invalid timestamp.');
  }
  if (Number.isNaN(new Date(nowMs).getTime())) {
    throw new HttpError(400, 'Invalid timestamp.');
  }
  return nowMs;
}

function validateTtlMs(ttlMs: unknown): number {
  if (typeof ttlMs !== 'number' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new HttpError(400, 'Reservation TTL must be a positive whole number of milliseconds.');
  }
  return ttlMs;
}

function requirePositiveId(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new HttpError(400, `Invalid ${label}.`);
  }
  return value;
}

function validateChannel(channel: unknown): AuditChannel {
  if (channel !== 'VIDEO_EMAIL' && channel !== 'MANUAL') {
    throw new HttpError(400, 'Invalid audit channel.');
  }
  return channel;
}

function validateNote(note: unknown): string {
  if (note === undefined || note === null) return '';
  if (typeof note !== 'string') {
    throw new HttpError(400, 'Audit note must be text.');
  }
  const trimmed = note.trim();
  if (trimmed.length > AUDIT_NOTE_MAX_LENGTH) {
    throw new HttpError(400, `Audit note must be ${AUDIT_NOTE_MAX_LENGTH} characters or fewer.`);
  }
  return trimmed;
}

function validateActorName(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, `${label} is required.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) {
    throw new HttpError(400, `${label} must be between 1 and 200 characters.`);
  }
  return trimmed;
}

function validateIsoTimestamp(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, `Invalid ${label}.`);
  }
  const trimmed = value.trim();
  const parsed = Date.parse(trimmed);
  if (!trimmed || Number.isNaN(parsed)) {
    throw new HttpError(400, `Invalid ${label}.`);
  }
  return new Date(parsed).toISOString();
}

function hasLeadVideosTable(db: DB): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lead_videos'")
      .get(),
  );
}

function countAuditUsage(db: DB, week: string, cutoffIso: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM lead_audits
       WHERE week_start = ?
         AND voided_at IS NULL
         AND (
           status = 'SENT'
           OR (status = 'RESERVED' AND created_at > ?)
         )`,
    )
    .get(week, cutoffIso) as { count: number } | undefined;
  return Number(row?.count ?? 0);
}

function buildUsageSummary(week: string, cap: number, used: number): AuditUsageSummary {
  return {
    week_start: week,
    cap,
    used,
    remaining: Math.max(0, cap - used),
  };
}

/**
 * Pure helper: returns the Monday YYYY-MM-DD calendar day that starts the week containing `nowMs`
 * in the caller-supplied `timeZone`. Never assumes a default time zone.
 */
export function weekStart(nowMs: number, timeZone: AuditTimeZoneInput): string {
  const validNowMs = validateTimestamp(nowMs);
  const tz = resolveTimeZone(timeZone);
  const { year, month, day } = calendarDayPartsInTimeZone(validNowMs, tz);
  const utcDay = new Date(Date.UTC(year, month - 1, day));
  const daysSinceMonday = (utcDay.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(year, month - 1, day - daysSinceMonday));
  return (
    String(monday.getUTCFullYear()).padStart(4, '0') +
    '-' +
    String(monday.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(monday.getUTCDate()).padStart(2, '0')
  );
}

/** Returns true iff `value` is a real YYYY-MM-DD calendar date that falls on a Monday. */
export function isMondayCalendarDay(value: string): boolean {
  if (typeof value !== 'string') return false;
  const parsed = calendarDay.safeParse(value);
  if (!parsed.success || parsed.data !== value) return false;
  return new Date(value + 'T00:00:00.000Z').getUTCDay() === 1;
}

/** Validates a Monday YYYY-MM-DD calendar day string, throwing HttpError 400 otherwise. */
export function parseMondayWeek(value: unknown): string {
  const parsed = calendarDay.safeParse(value);
  if (!parsed.success) {
    throw new HttpError(400, 'Enter the week start as a real YYYY-MM-DD Monday date.');
  }
  if (new Date(parsed.data + 'T00:00:00.000Z').getUTCDay() !== 1) {
    throw new HttpError(400, 'Week start must be a Monday (YYYY-MM-DD).');
  }
  return parsed.data;
}

/** Validates a caller-supplied weekly audit cap (whole number 0..100). */
export function validateWeeklyCap(cap: unknown): number {
  if (
    typeof cap !== 'number' ||
    !Number.isSafeInteger(cap) ||
    cap < AUDIT_WEEKLY_CAP_MIN ||
    cap > AUDIT_WEEKLY_CAP_MAX
  ) {
    throw new HttpError(
      400,
      `Weekly audit cap must be a whole number between ${AUDIT_WEEKLY_CAP_MIN} and ${AUDIT_WEEKLY_CAP_MAX}.`,
    );
  }
  return cap;
}

/**
 * Counts workspace-wide non-voided audits for a Monday `week`: all `SENT` audits plus
 * `RESERVED` rows strictly newer than `nowMs - ttlMs`.
 */
export function auditUsage(
  db: DB,
  week: string,
  nowMs: number = Date.now(),
  ttlMs: number = AUDIT_RESERVATION_TTL_MS,
): number {
  const validWeek = parseMondayWeek(week);
  const validNowMs = validateTimestamp(nowMs);
  const validTtlMs = validateTtlMs(ttlMs);
  const cutoffIso = new Date(validNowMs - validTtlMs).toISOString();
  return countAuditUsage(db, validWeek, cutoffIso);
}

/** Computes workspace-wide weekly audit usage summary against an explicit caller-supplied cap. */
export function auditUsageSummary(db: DB, options: AuditUsageSummaryOptions): AuditUsageSummary {
  const week = parseMondayWeek(options.weekStart);
  const cap = validateWeeklyCap(options.cap);
  const nowMs = validateTimestamp(options.nowMs ?? Date.now());
  const ttlMs = validateTtlMs(options.reservationTtlMs ?? AUDIT_RESERVATION_TTL_MS);
  const used = countAuditUsage(db, week, new Date(nowMs - ttlMs).toISOString());
  return buildUsageSummary(week, cap, used);
}

/** Returns the live (non-voided) audit row for a lead within its project, or null. */
export function getLiveLeadAudit(db: DB, projectId: number, leadId: number): LeadAudit | null {
  const pid = requirePositiveId(projectId, 'projectId');
  const lid = requirePositiveId(leadId, 'leadId');
  const row = db
    .prepare(
      `SELECT * FROM lead_audits
       WHERE project_id = ? AND lead_id = ? AND voided_at IS NULL
       LIMIT 1`,
    )
    .get(pid, lid) as LeadAudit | undefined;
  return row ?? null;
}

/** Returns a single audit row scoped to `(projectId, leadId, auditId)`, or null. */
export function getLeadAuditById(
  db: DB,
  projectId: number,
  leadId: number,
  auditId: number,
): LeadAudit | null {
  const pid = requirePositiveId(projectId, 'projectId');
  const lid = requirePositiveId(leadId, 'leadId');
  const aid = requirePositiveId(auditId, 'auditId');
  const row = db
    .prepare(
      `SELECT * FROM lead_audits
       WHERE id = ? AND project_id = ? AND lead_id = ?`,
    )
    .get(aid, pid, lid) as LeadAudit | undefined;
  return row ?? null;
}

/** Lists all audit rows (including voided history) for a lead within its project, newest first. */
export function listLeadAudits(db: DB, projectId: number, leadId: number): LeadAudit[] {
  const pid = requirePositiveId(projectId, 'projectId');
  const lid = requirePositiveId(leadId, 'leadId');
  return db
    .prepare(
      `SELECT * FROM lead_audits
       WHERE project_id = ? AND lead_id = ?
       ORDER BY created_at DESC, id DESC`,
    )
    .all(pid, lid) as LeadAudit[];
}

/**
 * Lists active (SENT or unexpired RESERVED, non-voided) audits for a Monday week, newest first,
 * optionally scoped to a set of reachable `projectIds`.
 */
export function listWeekAudits(db: DB, options: ListWeekAuditsOptions): WeekAuditItem[] {
  const week = parseMondayWeek(options.weekStart);
  const nowMs = validateTimestamp(options.nowMs ?? Date.now());
  const ttlMs = validateTtlMs(options.reservationTtlMs ?? AUDIT_RESERVATION_TTL_MS);
  const cutoffIso = new Date(nowMs - ttlMs).toISOString();

  if (options.projectIds !== undefined) {
    const projectIds = options.projectIds.map((id) => requirePositiveId(id, 'projectId'));
    if (projectIds.length === 0) return [];
    const placeholders = projectIds.map(() => '?').join(', ');
    return db
      .prepare(
        `SELECT a.*, l.name AS lead_name, p.name AS project_name
         FROM lead_audits a
         JOIN leads l ON l.id = a.lead_id AND l.project_id = a.project_id
         JOIN projects p ON p.id = a.project_id
         WHERE a.week_start = ?
           AND a.voided_at IS NULL
           AND (
             a.status = 'SENT'
             OR (a.status = 'RESERVED' AND a.created_at > ?)
           )
           AND a.project_id IN (${placeholders})
         ORDER BY COALESCE(a.sent_at, a.created_at) DESC, a.id DESC`,
      )
      .all(week, cutoffIso, ...projectIds) as WeekAuditItem[];
  }

  return db
    .prepare(
      `SELECT a.*, l.name AS lead_name, p.name AS project_name
       FROM lead_audits a
       JOIN leads l ON l.id = a.lead_id AND l.project_id = a.project_id
       JOIN projects p ON p.id = a.project_id
       WHERE a.week_start = ?
         AND a.voided_at IS NULL
         AND (
           a.status = 'SENT'
           OR (a.status = 'RESERVED' AND a.created_at > ?)
         )
       ORDER BY COALESCE(a.sent_at, a.created_at) DESC, a.id DESC`,
    )
    .all(week, cutoffIso) as WeekAuditItem[];
}

/**
 * Returns workspace-wide weekly usage counts alongside items scoped to reachable `projectIds`.
 */
export function getWeekAuditsSummary(db: DB, options: WeekAuditsSummaryOptions): WeekAuditsSummary {
  const week = parseMondayWeek(options.weekStart);
  const cap = validateWeeklyCap(options.cap);
  const nowMs = validateTimestamp(options.nowMs ?? Date.now());
  const ttlMs = validateTtlMs(options.reservationTtlMs ?? AUDIT_RESERVATION_TTL_MS);
  const used = countAuditUsage(db, week, new Date(nowMs - ttlMs).toISOString());
  const items = listWeekAudits(db, {
    weekStart: week,
    nowMs,
    reservationTtlMs: ttlMs,
    projectIds: options.projectIds,
  });
  return {
    ...buildUsageSummary(week, cap, used),
    items,
  };
}

/**
 * Atomically reserves a weekly audit slot for `(projectId, leadId)` inside a `BEGIN IMMEDIATE`
 * transaction. Replaces an expired `RESERVED` row for the same lead if present.
 */
export function reserveAudit(db: DB, input: ReserveAuditInput): ReserveAuditResult {
  const projectId = requirePositiveId(input.projectId, 'projectId');
  const leadId = requirePositiveId(input.leadId, 'leadId');
  const channel = validateChannel(input.channel);
  const videoId =
    input.videoId !== undefined && input.videoId !== null
      ? requirePositiveId(input.videoId, 'videoId')
      : null;
  const note = validateNote(input.note);
  const sentById = requirePositiveId(input.sentById, 'sentById');
  const sentBy = validateActorName(input.sentBy, 'Sender name');
  const cap = validateWeeklyCap(input.cap);
  const nowMs = validateTimestamp(input.nowMs ?? Date.now());
  const ttlMs = validateTtlMs(input.reservationTtlMs ?? AUDIT_RESERVATION_TTL_MS);
  const week = weekStart(nowMs, input.timeZone);
  const createdAt = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - ttlMs).toISOString();

  const tx = db.transaction((): ReserveAuditResult => {
    const lead = db
      .prepare('SELECT id FROM leads WHERE id = ? AND project_id = ?')
      .get(leadId, projectId);
    if (!lead) {
      throw new HttpError(404, 'Company not found.');
    }

    if (videoId !== null && hasLeadVideosTable(db)) {
      const video = db
        .prepare('SELECT id FROM lead_videos WHERE id = ? AND project_id = ? AND lead_id = ?')
        .get(videoId, projectId, leadId);
      if (!video) {
        throw new HttpError(404, 'Audit video not found for this company.');
      }
    }

    if (cap === 0) {
      throw new HttpError(409, 'Audits are switched off.');
    }

    const existing = db
      .prepare(
        `SELECT * FROM lead_audits
         WHERE project_id = ? AND lead_id = ? AND voided_at IS NULL
         LIMIT 1`,
      )
      .get(projectId, leadId) as LeadAudit | undefined;

    if (existing) {
      if (existing.status === 'SENT') {
        throw new HttpError(409, 'An audit has already been recorded for this company.');
      }
      if (existing.created_at > cutoffIso) {
        throw new HttpError(409, 'An audit send is already in progress for this company.');
      }
      db.prepare(
        `DELETE FROM lead_audits
         WHERE id = ? AND project_id = ? AND lead_id = ? AND status = 'RESERVED' AND voided_at IS NULL`,
      ).run(existing.id, projectId, leadId);
    }

    const used = countAuditUsage(db, week, cutoffIso);
    if (used >= cap) {
      throw new HttpError(409, `${used} of ${cap} audits sent this week.`);
    }

    const inserted = db
      .prepare(
        `INSERT INTO lead_audits (
           project_id, lead_id, channel, status, video_id, message_id,
           note, sent_by_id, sent_by, created_at, sent_at, week_start
         )
         VALUES (?, ?, ?, 'RESERVED', ?, NULL, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(projectId, leadId, channel, videoId, note, sentById, sentBy, createdAt, week);

    const auditId = Number(inserted.lastInsertRowid);
    const audit = db
      .prepare('SELECT * FROM lead_audits WHERE id = ? AND project_id = ? AND lead_id = ?')
      .get(auditId, projectId, leadId) as LeadAudit;

    return {
      audit,
      usage: buildUsageSummary(week, cap, used + 1),
    };
  });

  return tx.immediate();
}

/**
 * Transitions a `RESERVED` audit to `SENT` and optionally links a project- and lead-scoped
 * `email_messages` row. Does not mutate lead stages.
 */
export function finishAudit(db: DB, input: FinishAuditInput): LeadAudit {
  const projectId = requirePositiveId(input.projectId, 'projectId');
  const leadId = requirePositiveId(input.leadId, 'leadId');
  const auditId = requirePositiveId(input.auditId, 'auditId');
  const messageId =
    input.messageId !== undefined && input.messageId !== null
      ? requirePositiveId(input.messageId, 'messageId')
      : null;
  const nowMs = validateTimestamp(input.nowMs ?? Date.now());
  const sentAt = new Date(nowMs).toISOString();

  const tx = db.transaction((): LeadAudit => {
    const existing = db
      .prepare('SELECT * FROM lead_audits WHERE id = ? AND project_id = ? AND lead_id = ?')
      .get(auditId, projectId, leadId) as LeadAudit | undefined;
    if (!existing) {
      throw new HttpError(404, 'Audit reservation not found.');
    }
    if (existing.voided_at !== null) {
      throw new HttpError(409, 'This audit has already been voided.');
    }
    if (existing.status !== 'RESERVED') {
      throw new HttpError(409, 'This audit has already been completed.');
    }

    if (messageId !== null) {
      const msg = db
        .prepare('SELECT id FROM email_messages WHERE id = ? AND project_id = ? AND lead_id = ?')
        .get(messageId, projectId, leadId);
      if (!msg) {
        throw new HttpError(404, 'Email message not found for this company.');
      }
    }

    const updated = db
      .prepare(
        `UPDATE lead_audits
         SET status = 'SENT',
             sent_at = ?,
             message_id = COALESCE(?, message_id)
         WHERE id = ? AND project_id = ? AND lead_id = ? AND status = 'RESERVED' AND voided_at IS NULL`,
      )
      .run(sentAt, messageId, auditId, projectId, leadId);
    if (updated.changes !== 1) {
      throw new HttpError(409, 'This audit reservation can no longer be completed.');
    }

    return db
      .prepare('SELECT * FROM lead_audits WHERE id = ? AND project_id = ? AND lead_id = ?')
      .get(auditId, projectId, leadId) as LeadAudit;
  });

  return tx.immediate();
}

/**
 * Releases a `RESERVED` audit slot (for example after a refused send). Never deletes `SENT` or
 * voided rows, and strictly scopes to `(projectId, leadId, auditId)`.
 */
export function releaseAudit(db: DB, input: ReleaseAuditInput): boolean {
  const projectId = requirePositiveId(input.projectId, 'projectId');
  const leadId = requirePositiveId(input.leadId, 'leadId');
  const auditId = requirePositiveId(input.auditId, 'auditId');

  const tx = db.transaction((): boolean => {
    const deleted = db
      .prepare(
        `DELETE FROM lead_audits
         WHERE id = ? AND project_id = ? AND lead_id = ? AND status = 'RESERVED' AND voided_at IS NULL`,
      )
      .run(auditId, projectId, leadId);
    return deleted.changes > 0;
  });

  return tx.immediate();
}

/**
 * Records a manual `SENT` audit inside a `BEGIN IMMEDIATE` transaction. Idempotent when the lead
 * already has a live `SENT` audit (returns `created: false` without consuming another slot).
 */
export function recordManualAudit(db: DB, input: RecordManualAuditInput): RecordManualAuditResult {
  const projectId = requirePositiveId(input.projectId, 'projectId');
  const leadId = requirePositiveId(input.leadId, 'leadId');
  const note = validateNote(input.note);
  const sentById = requirePositiveId(input.sentById, 'sentById');
  const sentBy = validateActorName(input.sentBy, 'Sender name');
  const cap = validateWeeklyCap(input.cap);
  const nowMs = validateTimestamp(input.nowMs ?? Date.now());
  const ttlMs = validateTtlMs(input.reservationTtlMs ?? AUDIT_RESERVATION_TTL_MS);
  const week = weekStart(nowMs, input.timeZone);
  const stamp = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - ttlMs).toISOString();

  const tx = db.transaction((): RecordManualAuditResult => {
    const lead = db
      .prepare('SELECT id FROM leads WHERE id = ? AND project_id = ?')
      .get(leadId, projectId);
    if (!lead) {
      throw new HttpError(404, 'Company not found.');
    }

    const existing = db
      .prepare(
        `SELECT * FROM lead_audits
         WHERE project_id = ? AND lead_id = ? AND voided_at IS NULL
         LIMIT 1`,
      )
      .get(projectId, leadId) as LeadAudit | undefined;

    if (existing) {
      if (existing.status === 'SENT') {
        const used = countAuditUsage(db, week, cutoffIso);
        return {
          created: false,
          audit: existing,
          usage: buildUsageSummary(week, cap, used),
        };
      }
      if (existing.created_at > cutoffIso) {
        throw new HttpError(409, 'An audit send is already in progress for this company.');
      }
      if (cap === 0) {
        throw new HttpError(409, 'Audits are switched off.');
      }
      db.prepare(
        `DELETE FROM lead_audits
         WHERE id = ? AND project_id = ? AND lead_id = ? AND status = 'RESERVED' AND voided_at IS NULL`,
      ).run(existing.id, projectId, leadId);
    }

    if (cap === 0) {
      throw new HttpError(409, 'Audits are switched off.');
    }

    const used = countAuditUsage(db, week, cutoffIso);
    if (used >= cap) {
      throw new HttpError(409, `${used} of ${cap} audits sent this week.`);
    }

    const inserted = db
      .prepare(
        `INSERT INTO lead_audits (
           project_id, lead_id, channel, status, video_id, message_id,
           note, sent_by_id, sent_by, created_at, sent_at, week_start
         )
         VALUES (?, ?, 'MANUAL', 'SENT', NULL, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(projectId, leadId, note, sentById, sentBy, stamp, stamp, week);

    const auditId = Number(inserted.lastInsertRowid);
    const audit = db
      .prepare('SELECT * FROM lead_audits WHERE id = ? AND project_id = ? AND lead_id = ?')
      .get(auditId, projectId, leadId) as LeadAudit;

    return {
      created: true,
      audit,
      usage: buildUsageSummary(week, cap, used + 1),
    };
  });

  return tx.immediate();
}

/**
 * Voids the live audit for `(projectId, leadId)` (freeing its weekly slot and allowing a new live
 * audit under `one_live_audit_per_lead`). Does not mutate lead stages.
 */
export function voidAudit(db: DB, input: VoidAuditInput): LeadAudit {
  const projectId = requirePositiveId(input.projectId, 'projectId');
  const leadId = requirePositiveId(input.leadId, 'leadId');
  const auditId =
    input.auditId !== undefined ? requirePositiveId(input.auditId, 'auditId') : undefined;
  const voidedBy = validateActorName(input.voidedBy, 'Voider name');
  const nowMs = validateTimestamp(input.nowMs ?? Date.now());
  const voidedAt = new Date(nowMs).toISOString();

  const tx = db.transaction((): LeadAudit => {
    const lead = db
      .prepare('SELECT id FROM leads WHERE id = ? AND project_id = ?')
      .get(leadId, projectId);
    if (!lead) {
      throw new HttpError(404, 'Company not found.');
    }

    const existing =
      auditId !== undefined
        ? (db
            .prepare('SELECT * FROM lead_audits WHERE id = ? AND project_id = ? AND lead_id = ?')
            .get(auditId, projectId, leadId) as LeadAudit | undefined)
        : (db
            .prepare(
              `SELECT * FROM lead_audits
               WHERE project_id = ? AND lead_id = ? AND voided_at IS NULL
               LIMIT 1`,
            )
            .get(projectId, leadId) as LeadAudit | undefined);

    if (!existing) {
      if (auditId !== undefined) {
        throw new HttpError(404, 'Audit not found.');
      }
      throw new HttpError(409, 'No live audit exists for this company.');
    }
    if (existing.voided_at !== null) {
      throw new HttpError(409, 'This audit has already been voided.');
    }

    const updated = db
      .prepare(
        `UPDATE lead_audits
         SET voided_at = ?, voided_by = ?
         WHERE id = ? AND project_id = ? AND lead_id = ? AND voided_at IS NULL`,
      )
      .run(voidedAt, voidedBy, existing.id, projectId, leadId);
    if (updated.changes !== 1) {
      throw new HttpError(409, 'This audit has already been voided.');
    }

    return db
      .prepare('SELECT * FROM lead_audits WHERE id = ? AND project_id = ? AND lead_id = ?')
      .get(existing.id, projectId, leadId) as LeadAudit;
  });

  return tx.immediate();
}

/**
 * Counts `SENT`, non-voided audits whose `sent_at` lies in the half-open interval
 * `[fromIso, toIso)`, scoped to `projectId` or workspace-wide when `projectId` is null.
 */
export function auditsInRange(
  db: DB,
  projectId: number | null,
  fromIso: string,
  toIso: string,
): number {
  const from = validateIsoTimestamp(fromIso, 'fromIso');
  const to = validateIsoTimestamp(toIso, 'toIso');

  if (projectId !== null) {
    const pid = requirePositiveId(projectId, 'projectId');
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM lead_audits
         WHERE project_id = ?
           AND status = 'SENT'
           AND voided_at IS NULL
           AND sent_at >= ?
           AND sent_at < ?`,
      )
      .get(pid, from, to) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM lead_audits
       WHERE status = 'SENT'
         AND voided_at IS NULL
         AND sent_at >= ?
         AND sent_at < ?`,
    )
    .get(from, to) as { count: number } | undefined;
  return Number(row?.count ?? 0);
}

/** Deletes all audit rows for a lead within its project (used before deleting lead/messages). */
export function deleteLeadAudits(db: DB, projectId: number, leadId: number): number {
  const pid = requirePositiveId(projectId, 'projectId');
  const lid = requirePositiveId(leadId, 'leadId');
  const result = db
    .prepare('DELETE FROM lead_audits WHERE project_id = ? AND lead_id = ?')
    .run(pid, lid);
  return result.changes;
}
