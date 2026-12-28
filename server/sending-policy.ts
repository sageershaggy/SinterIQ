import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { HttpError } from './validation';
import { parseTimeZone } from '../shared/lead-filters';
import {
  COOLDOWN_HOURS_MAX,
  REPEAT_WINDOW_DAYS_MAX,
  validRestartSteps,
  BOUNCE_MIN_SAMPLE_MAX,
  BOUNCE_MIN_SAMPLE_MIN,
  BOUNCE_PAUSE_PERCENT_MAX,
  BOUNCE_PAUSE_PERCENT_MIN,
  BOUNCE_RECENT_LIMIT_MAX,
  BOUNCE_RECENT_LIMIT_MIN,
  BOUNCE_RECENT_WINDOW_MAX,
  BOUNCE_RECENT_WINDOW_MIN,
  BOUNCE_WINDOW_DAYS_MAX,
  BOUNCE_WINDOW_DAYS_MIN,
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  DEFAULT_SENDING_POLICY,
  EMAIL_RANGE_MAX,
  EMAIL_RANGE_MIN,
  EMAIL_TARGET_MAX,
  EMAIL_TARGET_MIN,
  RAMP_CAP_MAX,
  RAMP_CAP_MIN,
  REPLY_TARGET_MAX,
  REPLY_TARGET_MIN,
  REPLY_WARN_MAX,
  REPLY_WARN_MIN,
  WARMUP_DAYS_MAX,
  WARMUP_DAYS_MIN,
  effectiveCap,
  parseIsoDate,
  timeZoneLabel,
  todayInWorkspaceTimeZone,
  warmupState,
  workspaceDayBounds,
  type EmailTargetRange,
  type MailboxWarmup,
  type SendingPolicy,
  type WarmupRampStep,
} from '../shared/sending-policy';

export {
  BOUNCE_MIN_SAMPLE_MAX,
  BOUNCE_MIN_SAMPLE_MIN,
  BOUNCE_PAUSE_PERCENT_MAX,
  BOUNCE_PAUSE_PERCENT_MIN,
  BOUNCE_RECENT_LIMIT_MAX,
  BOUNCE_RECENT_LIMIT_MIN,
  BOUNCE_RECENT_WINDOW_MAX,
  BOUNCE_RECENT_WINDOW_MIN,
  BOUNCE_WINDOW_DAYS_MAX,
  BOUNCE_WINDOW_DAYS_MIN,
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  DEFAULT_SENDING_POLICY,
  EMAIL_RANGE_MAX,
  EMAIL_RANGE_MIN,
  EMAIL_TARGET_MAX,
  EMAIL_TARGET_MIN,
  RAMP_CAP_MAX,
  RAMP_CAP_MIN,
  REPLY_TARGET_MAX,
  REPLY_TARGET_MIN,
  REPLY_WARN_MAX,
  REPLY_WARN_MIN,
  WARMUP_DAYS_MAX,
  WARMUP_DAYS_MIN,
  effectiveCap,
  parseIsoDate,
  timeZoneLabel,
  todayInWorkspaceTimeZone,
  warmupState,
  workspaceDayBounds,
  type EmailTargetRange,
  type MailboxWarmup,
  type SendingPolicy,
  type WarmupRampStep,
};

export const SENDING_POLICY_KEY = 'sending_policy';

/**
 * Thrown when a mailbox or all brand mailboxes have reached their daily outreach cap.
 * Carries HTTP 409 for API callers and lets the funnel worker distinguish a daily-cap wait
 * from a permanent block.
 */
export class DailyCapReachedError extends HttpError {
  constructor(message: string) {
    super(409, message);
  }
}

export function mailboxDailyLimitMessage(cap: number): string {
  return `This mailbox reached today's limit (${cap}).`;
}

export function brandDailyLimitMessage(brandName: string, tz: string): string {
  return `All ${brandName} mailboxes reached today's limit. They reset at midnight (${timeZoneLabel(tz)}).`;
}

function readRawPolicyRecord(db: DB): Record<string, unknown> {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(SENDING_POLICY_KEY) as { value: string } | undefined;
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const cooldownHours = z.number().int().min(1).max(COOLDOWN_HOURS_MAX);
const repeatPauseDays = z.number().int().min(1).max(REPEAT_WINDOW_DAYS_MAX);
const restartSteps = z.array(z.number()).refine(
  validRestartSteps,
  'Restart percentages must increase each day and end at 100%.',
);

/**
 * Reads the workspace sending policy from `settings.sending_policy`, merged over defaults so a
 * missing key is always safe.
 */
export function readSendingPolicy(db: DB): SendingPolicy {
  const stored = readRawPolicyRecord(db);
  const revision =
    typeof stored.revision === 'number' &&
    Number.isInteger(stored.revision) &&
    stored.revision >= 1
      ? stored.revision
      : DEFAULT_SENDING_POLICY.revision;
  const timezone =
    typeof stored.timezone === 'string' && parseTimeZone(stored.timezone)?.kind === 'iana'
      ? stored.timezone
      : DEFAULT_SENDING_POLICY.timezone;
  const warmup_days =
    typeof stored.warmup_days === 'number' &&
    Number.isInteger(stored.warmup_days) &&
    stored.warmup_days >= WARMUP_DAYS_MIN &&
    stored.warmup_days <= WARMUP_DAYS_MAX
      ? stored.warmup_days
      : DEFAULT_SENDING_POLICY.warmup_days;
  const default_daily_cap =
    typeof stored.default_daily_cap === 'number' &&
    Number.isInteger(stored.default_daily_cap) &&
    stored.default_daily_cap >= DAILY_CAP_MIN &&
    stored.default_daily_cap <= DAILY_CAP_MAX
      ? stored.default_daily_cap
      : DEFAULT_SENDING_POLICY.default_daily_cap;

  let warmup_ramp: WarmupRampStep[] = DEFAULT_SENDING_POLICY.warmup_ramp.map((s) => ({ ...s }));
  if (Array.isArray(stored.warmup_ramp) && stored.warmup_ramp.length > 0) {
    const valid = stored.warmup_ramp.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as { week?: unknown }).week === 'number' &&
        Number.isInteger((item as { week: number }).week) &&
        (item as { week: number }).week >= 1 &&
        typeof (item as { cap?: unknown }).cap === 'number' &&
        Number.isInteger((item as { cap: number }).cap) &&
        (item as { cap: number }).cap >= RAMP_CAP_MIN &&
        (item as { cap: number }).cap <= RAMP_CAP_MAX,
    );
    if (valid) {
      warmup_ramp = (stored.warmup_ramp as WarmupRampStep[]).map((s) => ({
        week: s.week,
        cap: s.cap,
      }));
    }
  }

  const bounce_pause_percent =
    typeof stored.bounce_pause_percent === 'number' &&
    Number.isFinite(stored.bounce_pause_percent) &&
    stored.bounce_pause_percent >= BOUNCE_PAUSE_PERCENT_MIN &&
    stored.bounce_pause_percent <= BOUNCE_PAUSE_PERCENT_MAX
      ? stored.bounce_pause_percent
      : DEFAULT_SENDING_POLICY.bounce_pause_percent;
  const bounce_min_sample =
    typeof stored.bounce_min_sample === 'number' &&
    Number.isInteger(stored.bounce_min_sample) &&
    stored.bounce_min_sample >= BOUNCE_MIN_SAMPLE_MIN &&
    stored.bounce_min_sample <= BOUNCE_MIN_SAMPLE_MAX
      ? stored.bounce_min_sample
      : DEFAULT_SENDING_POLICY.bounce_min_sample;
  const bounce_window_days =
    typeof stored.bounce_window_days === 'number' &&
    Number.isInteger(stored.bounce_window_days) &&
    stored.bounce_window_days >= BOUNCE_WINDOW_DAYS_MIN &&
    stored.bounce_window_days <= BOUNCE_WINDOW_DAYS_MAX
      ? stored.bounce_window_days
      : DEFAULT_SENDING_POLICY.bounce_window_days;
  // The two numbers only make sense together, so an unusable pair falls back as a pair.
  const recentPairOk =
    typeof stored.bounce_recent_limit === 'number' &&
    Number.isInteger(stored.bounce_recent_limit) &&
    stored.bounce_recent_limit >= BOUNCE_RECENT_LIMIT_MIN &&
    stored.bounce_recent_limit <= BOUNCE_RECENT_LIMIT_MAX &&
    typeof stored.bounce_recent_window === 'number' &&
    Number.isInteger(stored.bounce_recent_window) &&
    stored.bounce_recent_window >= BOUNCE_RECENT_WINDOW_MIN &&
    stored.bounce_recent_window <= BOUNCE_RECENT_WINDOW_MAX &&
    stored.bounce_recent_limit <= stored.bounce_recent_window;
  const { bounce_recent_limit, bounce_recent_window } = (
    recentPairOk ? stored : DEFAULT_SENDING_POLICY
  ) as Pick<SendingPolicy, 'bounce_recent_limit' | 'bounce_recent_window'>;

  const email_target =
    typeof stored.email_target === 'number' &&
    Number.isInteger(stored.email_target) &&
    stored.email_target >= EMAIL_TARGET_MIN &&
    stored.email_target <= EMAIL_TARGET_MAX
      ? stored.email_target
      : DEFAULT_SENDING_POLICY.email_target;

  let email_range: EmailTargetRange =
    email_target >= DEFAULT_SENDING_POLICY.email_range.min &&
    email_target <= DEFAULT_SENDING_POLICY.email_range.max
      ? { ...DEFAULT_SENDING_POLICY.email_range }
      : { min: email_target, max: email_target };
  if (stored.email_range && typeof stored.email_range === 'object' && !Array.isArray(stored.email_range)) {
    const rawRange = stored.email_range as { min?: unknown; max?: unknown };
    if (
      typeof rawRange.min === 'number' &&
      Number.isInteger(rawRange.min) &&
      typeof rawRange.max === 'number' &&
      Number.isInteger(rawRange.max) &&
      rawRange.min >= EMAIL_RANGE_MIN &&
      rawRange.max <= EMAIL_RANGE_MAX &&
      rawRange.min <= email_target &&
      email_target <= rawRange.max
    ) {
      email_range = { min: rawRange.min, max: rawRange.max };
    }
  }

  const reply_target_minutes =
    typeof stored.reply_target_minutes === 'number' &&
    Number.isInteger(stored.reply_target_minutes) &&
    stored.reply_target_minutes >= REPLY_TARGET_MIN &&
    stored.reply_target_minutes <= REPLY_TARGET_MAX
      ? stored.reply_target_minutes
      : DEFAULT_SENDING_POLICY.reply_target_minutes;

  const defaultWarn = Math.min(DEFAULT_SENDING_POLICY.reply_warn_minutes, reply_target_minutes);
  const reply_warn_minutes =
    typeof stored.reply_warn_minutes === 'number' &&
    Number.isInteger(stored.reply_warn_minutes) &&
    stored.reply_warn_minutes >= REPLY_WARN_MIN &&
    stored.reply_warn_minutes <= REPLY_WARN_MAX &&
    stored.reply_warn_minutes <= reply_target_minutes
      ? stored.reply_warn_minutes
      : defaultWarn;

  return {
    revision,
    timezone,
    warmup_days,
    warmup_ramp,
    default_daily_cap,
    bounce_pause_percent,
    bounce_min_sample,
    bounce_window_days,
    bounce_recent_limit,
    bounce_recent_window,
    cooldown_hours:
      cooldownHours.safeParse(stored.cooldown_hours).data ?? DEFAULT_SENDING_POLICY.cooldown_hours,
    restart_steps: restartSteps.safeParse(stored.restart_steps).data ?? [
      ...DEFAULT_SENDING_POLICY.restart_steps,
    ],
    repeat_pause_days:
      repeatPauseDays.safeParse(stored.repeat_pause_days).data ??
      DEFAULT_SENDING_POLICY.repeat_pause_days,
    email_target,
    email_range,
    reply_target_minutes,
    reply_warn_minutes,
  };
}

/**
 * Counts deliveries sent or in-flight today (in `tz`) for one mailbox.
 * SENDING, SENT and UNKNOWN count; FAILED and BLOCKED do not.
 */
export function sentToday(
  db: DB,
  mailboxId: number,
  nowMs: number,
  tz: string,
  excludeKey: string | null = null,
): number {
  const { startMs, endMs } = workspaceDayBounds(nowMs, tz);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count FROM email_deliveries
       WHERE mailbox_id=? AND delivery_key IS NOT ? AND status IN ('SENDING','SENT','UNKNOWN')
         AND started_at>=? AND started_at<?`,
    )
    .get(mailboxId, excludeKey, startMs, endMs) as { count: number };
  return row.count;
}

/** Grouped `sentToday` count across all mailboxes for the current workspace day. */
export function sentTodayByMailbox(db: DB, nowMs: number, tz: string): Map<number, number> {
  const { startMs, endMs } = workspaceDayBounds(nowMs, tz);
  const rows = db
    .prepare(
      `SELECT mailbox_id, COUNT(*) AS count FROM email_deliveries
       WHERE mailbox_id IS NOT NULL AND status IN ('SENDING','SENT','UNKNOWN')
         AND started_at>=? AND started_at<?
       GROUP BY mailbox_id`,
    )
    .all(startMs, endMs) as Array<{ mailbox_id: number; count: number }>;
  return new Map(rows.map((row) => [row.mailbox_id, row.count]));
}

/**
 * Validates `warmup_started_on` from a mailbox POST/PUT payload:
 * - `null` or `''` -> `''` (already warm)
 * - `'YYYY-MM-DD'` must be a valid calendar date and not after today in the workspace timezone.
 */
export function validateWarmupStartDate(
  value: string | null | undefined,
  policy: Pick<SendingPolicy, 'timezone'>,
  nowMs: number,
): string {
  if (value === null || value === undefined || value.trim() === '') return '';
  const trimmed = value.trim();
  if (!parseIsoDate(trimmed)) {
    throw new HttpError(400, 'Enter a warm-up start date as YYYY-MM-DD.');
  }
  const today = todayInWorkspaceTimeZone(nowMs, policy.timezone);
  if (trimmed > today) {
    throw new HttpError(400, 'Warm-up start date cannot be in the future.');
  }
  return trimmed;
}

const rampStepSchema = z
  .object({
    week: z.number().int().min(1).max(20),
    cap: z.number().int().min(RAMP_CAP_MIN).max(RAMP_CAP_MAX),
  })
  .strict();

const emailRangeSchema = z
  .object({
    min: z.number().int().min(EMAIL_RANGE_MIN).max(EMAIL_RANGE_MAX),
    max: z.number().int().min(EMAIL_RANGE_MIN).max(EMAIL_RANGE_MAX),
  })
  .strict();

export const updateSendingPolicySchema = z
  .object({
    revision: z.number().int().min(1),
    timezone: z.string().trim().min(1).max(100).optional(),
    warmup_days: z.number().int().min(WARMUP_DAYS_MIN).max(WARMUP_DAYS_MAX).optional(),
    warmup_ramp: z.array(rampStepSchema).min(1).max(13).optional(),
    default_daily_cap: z.number().int().min(DAILY_CAP_MIN).max(DAILY_CAP_MAX).optional(),
    bounce_pause_percent: z
      .number()
      .finite()
      .min(BOUNCE_PAUSE_PERCENT_MIN)
      .max(BOUNCE_PAUSE_PERCENT_MAX)
      .optional(),
    bounce_min_sample: z
      .number()
      .int()
      .min(BOUNCE_MIN_SAMPLE_MIN)
      .max(BOUNCE_MIN_SAMPLE_MAX)
      .optional(),
    bounce_window_days: z
      .number()
      .int()
      .min(BOUNCE_WINDOW_DAYS_MIN)
      .max(BOUNCE_WINDOW_DAYS_MAX)
      .optional(),
    bounce_recent_limit: z
      .number()
      .int()
      .min(BOUNCE_RECENT_LIMIT_MIN)
      .max(BOUNCE_RECENT_LIMIT_MAX)
      .optional(),
    bounce_recent_window: z
      .number()
      .int()
      .min(BOUNCE_RECENT_WINDOW_MIN)
      .max(BOUNCE_RECENT_WINDOW_MAX)
      .optional(),
    cooldown_hours: cooldownHours.optional(),
    restart_steps: restartSteps.optional(),
    repeat_pause_days: repeatPauseDays.optional(),
    email_target: z.number().int().min(EMAIL_TARGET_MIN).max(EMAIL_TARGET_MAX).optional(),
    email_range: emailRangeSchema.optional(),
    reply_target_minutes: z.number().int().min(REPLY_TARGET_MIN).max(REPLY_TARGET_MAX).optional(),
    reply_warn_minutes: z.number().int().min(REPLY_WARN_MIN).max(REPLY_WARN_MAX).optional(),
  })
  .strict();

function assertValidRamp(ramp: WarmupRampStep[]) {
  for (let i = 1; i < ramp.length; i++) {
    if (ramp[i].week <= ramp[i - 1].week) {
      throw new HttpError(400, 'Warm-up ramp weeks must be in ascending order.');
    }
    if (ramp[i].cap < ramp[i - 1].cap) {
      throw new HttpError(400, 'Warm-up ramp limits must be in ascending order.');
    }
  }
}

export function installSendingPolicy(app: Express, deps: { db: DB }) {
  const { db } = deps;

  app.get('/api/settings/sending', (_req, res) => {
    res.json(readSendingPolicy(db));
  });

  app.put('/api/settings/sending', adminOnly, (req, res) => {
    const input = updateSendingPolicySchema.parse(req.body ?? {});
    const saved = db.transaction(() => {
      const next = saveSendingPolicySetting(db, input);
      audit(
        db,
        null,
        req.user.name,
        'settings.sending_updated',
        `Sending rules updated: timezone=${next.timezone}, warmup_days=${next.warmup_days}, default_daily_cap=${next.default_daily_cap}, bounce_pause_percent=${next.bounce_pause_percent}, bounce_min_sample=${next.bounce_min_sample}, bounce_window_days=${next.bounce_window_days}, bounce_recent_limit=${next.bounce_recent_limit}, bounce_recent_window=${next.bounce_recent_window}, ` +
          `cooldown_hours=${next.cooldown_hours}, restart_steps=${next.restart_steps.join('/')}, repeat_pause_days=${next.repeat_pause_days}, ` +
          `email_target=${next.email_target}, email_range=${next.email_range.min}-${next.email_range.max}.`,
      );
      return next;
    })();
    res.json(saved);
  });
}

export function saveSendingPolicySetting(db: DB, input: z.infer<typeof updateSendingPolicySchema>) {
  let nextTimezone: string | undefined;
  if (input.timezone !== undefined) {
    const parsed = parseTimeZone(input.timezone);
    if (!parsed || parsed.kind !== 'iana') {
      throw new HttpError(400, 'Enter a valid IANA time zone (for example, Asia/Dubai).');
    }
    nextTimezone = parsed.zone;
  }
  if (input.warmup_ramp !== undefined) {
    assertValidRamp(input.warmup_ramp);
  }

  const current = readSendingPolicy(db);
  if (input.revision !== current.revision) {
    throw new HttpError(409, 'Sending settings changed. Reload before saving.');
  }
  const raw = readRawPolicyRecord(db);
  const nextTarget = input.email_target ?? current.email_target;
  const nextRange: EmailTargetRange = input.email_range
    ? { min: input.email_range.min, max: input.email_range.max }
    : { ...current.email_range };
  if (nextRange.min > nextRange.max || nextTarget < nextRange.min || nextTarget > nextRange.max) {
    throw new HttpError(400, 'Daily email target must be within the target range.');
  }
  const nextRecentLimit = input.bounce_recent_limit ?? current.bounce_recent_limit;
  const nextRecentWindow = input.bounce_recent_window ?? current.bounce_recent_window;
  if (nextRecentLimit > nextRecentWindow) {
    throw new HttpError(
      400,
      'The number of bounces that pauses a mailbox cannot be more than the number of recent emails checked.',
    );
  }
  const nextReplyTarget = input.reply_target_minutes ?? current.reply_target_minutes;
  const nextReplyWarn =
    input.reply_warn_minutes ??
    (input.reply_target_minutes !== undefined
      ? Math.min(current.reply_warn_minutes, nextReplyTarget)
      : current.reply_warn_minutes);
  if (nextReplyWarn > nextReplyTarget) {
    throw new HttpError(400, 'Reply warning time cannot exceed the reply target.');
  }
  const next: SendingPolicy = {
    revision: current.revision + 1,
    timezone: nextTimezone ?? current.timezone,
    warmup_days: input.warmup_days ?? current.warmup_days,
    warmup_ramp: input.warmup_ramp
      ? input.warmup_ramp.map((s) => ({ week: s.week, cap: s.cap }))
      : current.warmup_ramp,
    default_daily_cap: input.default_daily_cap ?? current.default_daily_cap,
    bounce_pause_percent: input.bounce_pause_percent ?? current.bounce_pause_percent,
    bounce_min_sample: input.bounce_min_sample ?? current.bounce_min_sample,
    bounce_window_days: input.bounce_window_days ?? current.bounce_window_days,
    bounce_recent_limit: nextRecentLimit,
    bounce_recent_window: nextRecentWindow,
    cooldown_hours: input.cooldown_hours ?? current.cooldown_hours,
    restart_steps: input.restart_steps ?? current.restart_steps,
    repeat_pause_days: input.repeat_pause_days ?? current.repeat_pause_days,
    email_target: nextTarget,
    email_range: nextRange,
    reply_target_minutes: nextReplyTarget,
    reply_warn_minutes: nextReplyWarn,
  };
  db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(
    SENDING_POLICY_KEY,
    JSON.stringify({ ...raw, ...next }),
  );
  return next;
}
