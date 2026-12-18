import type { DB } from './database';
import type { Lead } from '../shared/types';
import type { BrandVoiceKit } from '../shared/brand-voice';

export function providerKit(kit: BrandVoiceKit) {
  return {
    tone_rules: kit.tone_rules,
    proof_points: kit.proof_points.map(({ claim }) => ({ claim })),
    banned_phrases: kit.banned_phrases,
  };
}

export function providerPrivacy(db: DB, lead: Lead) {
  const contacts = db
    .prepare('SELECT name,phone FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .all(lead.project_id, lead.id) as { name: string; phone: string }[];
  const senders = db
    .prepare(
      "SELECT DISTINCT from_name FROM incoming_messages WHERE project_id=? AND lead_id=? AND from_name<>''",
    )
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  return {
    names: [lead.contact_name, ...contacts.map((c) => c.name), ...senders],
    phones: [lead.contact_phone, ...contacts.map((c) => c.phone)],
    notes: lead.notes || '',
  };
}

export type ProviderPrivacy = ReturnType<typeof providerPrivacy>;

// Decode for detection only. Each normalized code unit points back to the
// original span, including nested percent escapes and compatibility characters.
function detectionText(raw: string) {
  let text = raw;
  let start: number[] | undefined;
  let end: number[] | undefined;
  const transform = (pattern: RegExp, decode: (part: string) => string) => {
    const starts: number[] = [],
      ends: number[] = [];
    let cursor = 0;
    const copy = (until: number) => {
      for (; cursor < until; cursor++) {
        starts.push(start?.[cursor] ?? cursor);
        ends.push(end?.[cursor] ?? cursor + 1);
      }
    };
    const next = text.replace(pattern, (part: string, offset: number) => {
      const replacement = decode(part);
      if (replacement === part) return part;
      copy(offset);
      cursor = offset + part.length;
      for (let i = 0; i < replacement.length; i++) {
        starts.push(start?.[offset] ?? offset);
        ends.push(end?.[cursor - 1] ?? cursor);
      }
      return replacement;
    });
    if (next === text) return;
    copy(text.length);
    start = starts;
    end = ends;
    text = next;
  };
  for (let pass = 0; pass < 3; pass++) {
    const before = text;
    transform(/[^\x00-\x7f]/gu, (c) => c.normalize('NFKC'));
    transform(
      /%(?:f[0-4](?:%[89ab][\da-f]){3}|e[\da-f](?:%[89ab][\da-f]){2}|[cd][\da-f]%[89ab][\da-f]|[\da-f]{2})/gi,
      (part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      },
    );
    transform(/&(?:commat|#0*64|#x0*40);/gi, () => '@');
    if (before === text) break;
  }
  return { text, start, end };
}

export function providerScreen(privacy?: ProviderPrivacy) {
  const normalize = (s: string) => detectionText(s).text;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = new Set(
    privacy?.names.flatMap((n) => normalize(n || '').split(/\s+/)).filter((n) => n.length >= 2),
  );
  const namePattern = names.size
    ? new RegExp(
        '(?<![\\p{L}\\p{M}])(?:' + [...names].map(escape).join('|') + ')(?![\\p{L}\\p{M}])',
        'giu',
      )
    : null;
  const phoneNumber = /\+?\p{Nd}(?:[\s()./\u00b7\p{Pd}]*\p{Nd}){6,}/gu;
  const address = /[^\s<>@,;()]{1,128}\s*@\s*[^\s<>@,;()]+/gu;
  const patterns = [
    /(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*linkedin\.com\/(?:in|pub|profile\/view)\b[^\s<>"')]+/gi,
    /\b(?:mailto|tel):[^\s<>]+/gi,
    address,
    phoneNumber,
  ];
  for (const phone of privacy?.phones ?? []) {
    const digits = phone?.replace(/\D/g, '');
    if (digits?.length >= 5) patterns.push(new RegExp(digits.split('').join('[\\s()./–-]*'), 'g'));
  }
  const notes = normalize(privacy?.notes || '').trim();
  if (notes) patterns.push(new RegExp(notes.split(/\s+/).map(escape).join('\\s+'), 'giu'));
  if (namePattern) patterns.push(namePattern);

  return (raw: string, redact: (original: string) => string = () => '[redacted]') => {
    const { text, start, end } = detectionText(raw);
    // A percent-encoded space is inside the URL, even though the decoded
    // detection text contains whitespace there.
    const urls = [...raw.matchAll(/\b(?:https?:\/\/|www\.|internal:)[^\s<>"]+/gi)];
    const spans: [number, number][] = [];
    for (const pattern of patterns) {
      if (pattern === address && !text.includes('@')) continue;
      for (const match of text.matchAll(pattern)) {
        const i = match.index;
        const originalStart = start?.[i] ?? i;
        if (
          pattern === namePattern &&
          urls.some((u) => originalStart >= u.index && originalStart < u.index + u[0].length)
        )
          continue;
        if (pattern === phoneNumber && /^\d{4}-\d\d-\d\d$/.test(match[0])) continue;
        const j = i + match[0].replace(/[.,;:!?]+$/, '').length;
        spans.push([originalStart, end?.[j - 1] ?? j]);
      }
    }
    const merged: [number, number][] = [];
    for (const [i, j] of spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
      const prior = merged.at(-1);
      if (prior && i < prior[1]) prior[1] = Math.max(prior[1], j);
      else merged.push([i, j]);
    }
    let out = '',
      cursor = 0;
    for (const [i, j] of merged) {
      out += raw.slice(cursor, i) + redact(raw.slice(i, j));
      cursor = j;
    }
    return out + raw.slice(cursor);
  };
}

// These are server-defined identifiers and validated enums in the projections.
const identifiers = new Set([
  'key',
  'angle',
  'reply_category',
  'greeting_style',
  'fit_band',
  'source',
]);
export function screenDraftInput<T extends object>(input: T, privacy?: ProviderPrivacy): T {
  const screen = providerScreen(privacy);
  return JSON.parse(
    JSON.stringify(input, function (key, value) {
      if (typeof value !== 'string') return value;
      if (identifiers.has(key) && /^[a-z][a-z0-9_-]*$/i.test(value)) return value;
      if (Array.isArray(this) && this === (input as { merge_fields?: unknown }).merge_fields)
        return value;
      return screen(value);
    }),
  );
}
