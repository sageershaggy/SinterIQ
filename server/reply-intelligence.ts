import { z } from 'zod';
import type { AiConfig, Generate } from './ai';
import { stripPersonal } from './signals';
import { HttpError, requiredText, text } from './validation';
import { replyCategories, type ReplyCategory } from '../shared/mailbox';
import { countryTimezoneOffsetHours, scheduleNextSend } from '../shared/schedule';

const dayMs = 86_400_000;
const hourMs = 3_600_000;

const oooSubjectPattern =
  /\b(out\s+of\s+(?:the\s+)?office|automatic\s+reply|auto[\s-]?reply|autoreply|abwesenheitsnotiz|absence\s+du\s+bureau|away\s+from\s+(?:the\s+)?office|on\s+annual\s+leave|vacation\s+reply)\b/i;

const oooBodyPattern =
  /\b(this\s+is\s+an\s+automatic\s+reply|auto[\s-]?generated\s+(?:reply|message|response)|i(?:'m|\s+am)\s+(?:currently\s+)?(?:out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|on\s+(?:annual\s+)?leave|on\s+vacation|on\s+holiday|traveling\s+with\s+limited)|i(?:'ll|\s+will)\s+be\s+(?:out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|on\s+(?:annual\s+)?leave|on\s+vacation|on\s+holiday)|currently\s+out\s+of\s+(?:the\s+)?office|out\s+of\s+(?:the\s+)?office\s+(?:until|through|from|today)|(?:will\s+)?have\s+limited\s+access\s+to\s+(?:my\s+)?email|abwesenheitsnotiz|bin\s+(?:derzeit\s+)?nicht\s+im\s+(?:büro|buero|haus))\b/i;

const unsubscribePattern =
  /\b(unsubscribe|remove\s+me|stop\s+emailing|take\s+me\s+off|opt\s+me\s+out|do\s+not\s+contact\s+me)\b/i;

const monthMap: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function validUtcDay(year: number, monthIndex: number, day: number): number | null {
  if (year < 2000 || year > 2100 || monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31)
    return null;
  const ms = Date.UTC(year, monthIndex, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== monthIndex || d.getUTCDate() !== day)
    return null;
  return ms;
}

function addBusinessDays(baseDayMs: number, count: number): number {
  let current = baseDayMs;
  let added = 0;
  while (added < count) {
    current += dayMs;
    const dow = new Date(current).getUTCDay();
    if (dow !== 0 && dow !== 6) added++;
  }
  return current;
}

function inferYear(monthIndex: number, day: number, ref: Date): number {
  const refYear = ref.getUTCFullYear();
  const refDay = Date.UTC(refYear, ref.getUTCMonth(), ref.getUTCDate());
  const thisYear = validUtcDay(refYear, monthIndex, day);
  if (thisYear !== null && thisYear >= refDay) return refYear;
  return refYear + 1;
}

function extractReturnDate(source: string, receivedAt: string): string {
  const parsedRef = Date.parse(receivedAt);
  const ref = new Date(Number.isFinite(parsedRef) ? parsedRef : Date.now());
  const baseDayMs = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const minDayMs = baseDayMs + dayMs;
  const maxDayMs = baseDayMs + 30 * dayMs;

  const candidates: Array<{ ms: number; priority: number; index: number }> = [];
  const cuePrefix = /\b(?:back|return(?:ing)?|until|through|till|to|bis(?:\s+zum)?)\s+(?:on\s+)?$/i;
  const record = (ms: number | null, index: number) => {
    if (ms === null) return;
    const before = source.slice(Math.max(0, index - 30), index);
    const priority = cuePrefix.test(before) ? 2 : 1;
    candidates.push({ ms, priority, index });
  };

  // ISO dates: YYYY-MM-DD
  for (const m of source.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    record(validUtcDay(Number(m[1]), Number(m[2]) - 1, Number(m[3])), m.index ?? 0);
  }
  // Month Day[, Year]: "Dec 15", "December 15, 2026"
  for (const m of source.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:[,\s]+(\d{4}))?\b/gi,
  )) {
    const mon = monthMap[m[1].toLowerCase()];
    const dayNum = Number(m[2]);
    const year = m[3] ? Number(m[3]) : inferYear(mon, dayNum, ref);
    record(validUtcDay(year, mon, dayNum), m.index ?? 0);
  }
  // Day Month [Year]: "18 Dec 2026", "18 December"
  for (const m of source.matchAll(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:[,\s]+(\d{4}))?\b/gi,
  )) {
    const dayNum = Number(m[1]);
    const mon = monthMap[m[2].toLowerCase()];
    const year = m[3] ? Number(m[3]) : inferYear(mon, dayNum, ref);
    record(validUtcDay(year, mon, dayNum), m.index ?? 0);
  }
  // Numeric dates: MM/DD/YYYY or DD.MM.YYYY
  for (const m of source.matchAll(/\b(\d{1,2})([/.])(\d{1,2})\2(\d{4})\b/g)) {
    const a = Number(m[1]);
    const sep = m[2];
    const b = Number(m[3]);
    const year = Number(m[4]);
    let mon: number;
    let dayNum: number;
    if (sep === '.') {
      dayNum = a;
      mon = b - 1;
    } else if (a > 12) {
      dayNum = a;
      mon = b - 1;
    } else {
      mon = a - 1;
      dayNum = b;
    }
    record(validUtcDay(year, mon, dayNum), m.index ?? 0);
  }

  const future = candidates.filter((c) => c.ms >= minDayMs);
  if (future.length) {
    // Prefer explicitly return-cued dates, then the latest date in text (handles "from X until Y").
    future.sort((a, b) => b.priority - a.priority || b.index - a.index);
    const chosen = Math.min(maxDayMs, Math.max(minDayMs, future[0].ms));
    return formatUtcDay(chosen);
  }
  return formatUtcDay(addBusinessDays(baseDayMs, 4));
}

export interface ReplyHeuristicResult {
  category: 'OUT_OF_OFFICE' | 'UNSUBSCRIBE' | '';
  summary: string;
  ooo_return_date: string | null;
}

/**
 * Deterministic detection for Out-of-Office auto-replies and explicit unsubscribe requests.
 * Past-tense human replies ("I was out last week") deliberately do NOT trigger OUT_OF_OFFICE.
 */
export function detectReplyHeuristic(
  subject: string,
  body: string,
  receivedAt: string,
): ReplyHeuristicResult {
  const cleanSubject = (subject || '').trim();
  const cleanBody = (body || '').trim();
  const combined = cleanSubject + '\n' + cleanBody;

  if (oooSubjectPattern.test(cleanSubject) || oooBodyPattern.test(cleanBody)) {
    const returnDate = extractReturnDate(combined, receivedAt);
    return {
      category: 'OUT_OF_OFFICE',
      summary: 'Out-of-office auto-reply detected; expected return ' + returnDate + '.',
      ooo_return_date: returnDate,
    };
  }
  if (unsubscribePattern.test(combined)) {
    return {
      category: 'UNSUBSCRIBE',
      summary: 'Recipient requested to be removed from future emails.',
      ooo_return_date: null,
    };
  }
  return { category: '', summary: '', ooo_return_date: null };
}

/** Computes a business-day 09:00 timestamp for snoozing a sequence to an OOO return date. */
export function snoozeTargetForDate(
  returnDate: string,
  receivedAt: string,
  country = '',
): number {
  const receivedMs = Date.parse(receivedAt);
  const floorMs = Number.isFinite(receivedMs) ? receivedMs : Date.now();
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(returnDate);
  if (!parts) {
    return scheduleNextSend(floorMs, 4, '09:00', { skipWeekends: true, country });
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]) - 1;
  const dayNum = Number(parts[3]);
  const offsetHours = country ? countryTimezoneOffsetHours(country) : null;
  const dayStartMs =
    offsetHours !== null
      ? Date.UTC(year, month, dayNum, 0, 0, 0) - offsetHours * hourMs
      : new Date(year, month, dayNum, 0, 0, 0, 0).getTime();
  const scheduled = scheduleNextSend(dayStartMs, 0, '09:00', { skipWeekends: true, country });
  return Math.max(scheduled, floorMs);
}

const classifySchema = z.object({
  category: z.enum(replyCategories),
  summary: requiredText(300),
  ooo_return_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

const classifyPrompt = [
  'You classify inbound B2B sales email replies into exactly one category:',
  'INTERESTED, QUESTION, REFERRAL, NOT_NOW, NOT_INTERESTED, OUT_OF_OFFICE, or UNSUBSCRIBE.',
  'Return strict JSON: {"category": string, "summary": string, "ooo_return_date": string | null}.',
  'Rules: "summary" is one concise sentence describing what the sender asked or communicated.',
  'Set "ooo_return_date" to YYYY-MM-DD only when category is OUT_OF_OFFICE and a return date is stated, otherwise null.',
  'Do not classify a human reply mentioning past absence (e.g. "I was out last week") as OUT_OF_OFFICE.',
].join(' ');

function validIsoDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return validUtcDay(Number(match[1]), Number(match[2]) - 1, Number(match[3])) !== null
    ? value
    : null;
}

export async function classifyReplyWithAi(
  deps: { generate: Generate; aiConfig: AiConfig },
  input: {
    subject: string;
    body: string;
    received_at: string;
    company: string;
    project_name: string;
  },
): Promise<{ category: ReplyCategory; summary: string; ooo_return_date: string | null }> {
  const raw = await deps.generate(deps.aiConfig, classifyPrompt, {
    subject: stripPersonal(input.subject).slice(0, 300),
    body: stripPersonal(input.body).slice(0, 4000),
    received_at: input.received_at,
    company: input.company,
    project_name: input.project_name,
  });
  const parsed = classifySchema.safeParse(raw);
  if (!parsed.success)
    throw new HttpError(502, 'The AI returned an unusable reply classification.');
  return {
    category: parsed.data.category,
    summary: parsed.data.summary,
    ooo_return_date:
      parsed.data.category === 'OUT_OF_OFFICE' ? validIsoDay(parsed.data.ooo_return_date) : null,
  };
}

const suggestSchema = z.object({
  reply: requiredText(4000),
  notes: text(600).default(''),
});

const suggestPrompt = [
  'You draft concise, natural plain-text replies to inbound B2B email responses for a human salesperson to review before sending.',
  'Return strict JSON: {"reply": string, "notes": string}.',
  'Rules: answer the sender directly, stay grounded in the supplied project, qualification, and booking_link fields.',
  'If the sender is interested or asking to meet and booking_link is non-empty, include booking_link cleanly.',
  'Never invent prices, timelines, case studies, or commitments not in the context.',
  'Do not include a signature or unsubscribe footer; those are added automatically when sent.',
  'Keep it plain text (no HTML), concise (under 130 words), and helpful. "notes" is one sentence on the approach.',
].join(' ');

export async function suggestReplyWithAi(
  deps: { generate: Generate; aiConfig: AiConfig },
  input: {
    inbound_subject: string;
    inbound_body: string;
    reply_category: string;
    project: { name: string; description: string; summary: string };
    company: { name: string; industry: string; country: string; city: string; website: string };
    contact_role: string;
    why_qualified: string;
    best_service: string;
    booking_link: string;
  },
): Promise<{ reply: string; notes: string }> {
  const raw = await deps.generate(deps.aiConfig, suggestPrompt, {
    inbound_subject: stripPersonal(input.inbound_subject).slice(0, 300),
    inbound_body: stripPersonal(input.inbound_body).slice(0, 4000),
    reply_category: input.reply_category,
    project: input.project,
    company: input.company,
    contact_role: input.contact_role,
    why_qualified: input.why_qualified,
    best_service: input.best_service,
    booking_link: input.booking_link,
  });
  const parsed = suggestSchema.safeParse(raw);
  if (!parsed.success)
    throw new HttpError(502, 'The AI returned an unusable reply draft.');
  return {
    reply: parsed.data.reply,
    notes: parsed.data.notes,
  };
}
