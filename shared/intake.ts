import { DEFAULT_WORKING_HOURS, workingMinutesBetween, type WorkingHours } from './sales';
import type { Stage } from './stages';

export const intakeHows = ['CAMPAIGN_FORM', 'PHONE', 'EMAIL', 'TYPED'] as const;
export type IntakeHow = (typeof intakeHows)[number];

export const intakeHowLabels: Record<IntakeHow, string> = {
  CAMPAIGN_FORM: 'Campaign form',
  PHONE: 'Phone call',
  EMAIL: 'Email',
  TYPED: 'Typed in',
};

export interface LeadIntakeRow {
  id: number;
  project_id: number;
  lead_id: number;
  how: IntakeHow;
  campaign_id: number | null;
  campaign_name: string;
  submission_id: number | null;
  detail: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  created_by_id: number | null;
  created_by_name: string;
  created_at: string;
}

export interface LeadIntakeSummary {
  how: IntakeHow;
  detail: string;
  campaign_name: string;
  created_at: string;
}

/** Stages before first contact: New, Assigned or Qualified. */
export const beforeContactStages: readonly Stage[] = ['NEW', 'ASSIGNED', 'QUALIFIED'];
export function isStageBeforeContact(stage: Stage): boolean {
  return beforeContactStages.includes(stage);
}

/**
 * The "They came to us" chip shows only while the company is marked AND at New or Assigned
 * (locked before the check). Never shown once Contacted or later.
 */
export function shouldShowCameToUsChip(lead: {
  came_to_us_at?: string | null;
  stage?: Stage;
}): boolean {
  return Boolean(lead.came_to_us_at) && (lead.stage === 'NEW' || lead.stage === 'ASSIGNED');
}

/** Shortens the company's own words to `max` characters (default 120) for list rows. */
export function shortenIntakeDetail(detail: string | null | undefined, max = 120): string {
  const clean = (detail ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
}

function calendarParts(utcMs: number, timeZone?: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  const hourNum = Number(get('hour')) % 24;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hhmm: `${String(hourNum).padStart(2, '0')}:${get('minute').padStart(2, '0')}`,
  };
}

/**
 * Formats an intake timestamp in the viewer's time zone (`timeZone` defaults to the runtime's
 * local zone): `"13:05"` when on the same calendar day as `nowMs`, else `"12 Jun, 13:05"`.
 */
export function formatIntakeTime(
  iso: string | null | undefined,
  options?: { nowMs?: number; timeZone?: string },
): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const nowMs = options?.nowMs ?? Date.now();
  const tz = options?.timeZone;
  try {
    const p = calendarParts(ms, tz);
    const today = calendarParts(nowMs, tz);
    if (p.year === today.year && p.month === today.month && p.day === today.day) {
      return p.hhmm;
    }
    return `${p.day} ${p.month}, ${p.hhmm}`;
  } catch {
    const p = calendarParts(ms, 'UTC');
    return `${p.day} ${p.month}, ${p.hhmm}`;
  }
}

export const CAME_TO_US_OVERDUE_WORKING_MINUTES = 4 * 60;

export interface WaitingInfo {
  label: string;
  since: string;
  overdue: boolean;
  workingMinutes: number;
}

/**
 * Formats how long a came-to-us company has waited since `came_to_us_at`, in the viewer's time
 * zone, flagging `overdue` once 4 working hours (240 working minutes) have passed.
 */
export function formatWaiting(
  cameToUsAt: string | null | undefined,
  options?: { nowMs?: number; timeZone?: string; workingHours?: WorkingHours },
): WaitingInfo | null {
  if (!cameToUsAt) return null;
  const fromMs = Date.parse(cameToUsAt);
  if (!Number.isFinite(fromMs)) return null;
  const nowMs = options?.nowMs ?? Date.now();
  const elapsedMin = Math.max(0, Math.floor((nowMs - fromMs) / 60_000));

  let label: string;
  if (elapsedMin < 1) {
    label = 'Waiting < 1 min';
  } else if (elapsedMin < 60) {
    label = `Waiting ${elapsedMin} min`;
  } else if (elapsedMin < 48 * 60) {
    label = `Waiting ${Math.floor(elapsedMin / 60)} h`;
  } else {
    label = `Waiting ${Math.floor(elapsedMin / (24 * 60))} d`;
  }

  const viewerZone =
    options?.timeZone ||
    (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '') ||
    DEFAULT_WORKING_HOURS.time_zone;
  const hours: WorkingHours = options?.workingHours ?? {
    ...DEFAULT_WORKING_HOURS,
    time_zone: viewerZone,
  };
  let workingMinutes = 0;
  try {
    workingMinutes = workingMinutesBetween(cameToUsAt, new Date(nowMs).toISOString(), hours);
  } catch {
    workingMinutes = workingMinutesBetween(
      cameToUsAt,
      new Date(nowMs).toISOString(),
      DEFAULT_WORKING_HOURS,
    );
  }
  const since = formatIntakeTime(cameToUsAt, { nowMs, timeZone: options?.timeZone });
  return {
    label,
    since,
    overdue: workingMinutes >= CAME_TO_US_OVERDUE_WORKING_MINUTES,
    workingMinutes,
  };
}
