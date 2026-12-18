import { contactNames, namesPerson } from './person-record';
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
  const names = contactNames(db, lead);
  if (namesPerson(lead, names)) names.push(lead.name);
  const phones = db
    .prepare('SELECT phone FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  const senders = db
    .prepare(
      "SELECT DISTINCT from_name FROM incoming_messages WHERE project_id=? AND lead_id=? AND from_name<>''",
    )
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  return {
    names: [...names, ...senders],
    phones: [lead.contact_phone, ...phones],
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
    transform(/[\uff01-\uff5e]/gu, (c) => c.normalize('NFKC'));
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
    transform(/&(?:commat|period|nbsp|amp|#(?:x[\da-f]{1,8}|\d{1,8}));/gi, (entity) => {
      const code = entity.slice(1, -1).toLowerCase();
      if (code === 'commat') return '@';
      if (code === 'period') return '.';
      if (code === 'nbsp') return ' ';
      if (code === 'amp') return '&';
      const n = code.startsWith('#x') ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n <= 0x10ffff ? String.fromCodePoint(n) : entity;
    });
    if (before === text) break;
  }
  // Decode first so an escaped combining mark and its base occupy one span.
  // Leave the source (including its accent form) intact outside redactions.
  transform(/[^\x00-\x7f]\p{M}*|[\x00-\x7f]\p{M}+/gu, (part) =>
    part
      .normalize('NFC')
      .normalize('NFKD')
      .replace(/[\p{M}\u200b-\u200d\ufeff]/gu, ''),
  );
  return { text, start, end };
}

export function providerScreen(privacy?: ProviderPrivacy) {
  const normalize = (s: string) => detectionText(s).text;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = new Set<string>();
  const full = new Set<string>();
  for (const name of privacy?.names ?? []) {
    const words = normalize(name || '').match(/[\p{L}\p{N}]+/gu) ?? [];
    for (const word of words) if (word.length >= 2) parts.add(escape(word));
    if (words.length > 1) full.add(words.map(escape).join('[\\s._+’\\x27\\p{Pd}]*'));
  }
  const namePattern = parts.size
    ? new RegExp('(?<!\\p{L})(?:' + [...parts].join('|') + ')(?!\\p{L})', 'giu')
    : null;
  const fullNamePattern = full.size ? new RegExp([...full].join('|'), 'giu') : null;
  const phoneNumber = /(?:\+\s*)?\p{Nd}(?:[\s()./\u00b7\p{Pd}]*\p{Nd}){6,}/gu;
  const address =
    /[^\s<>@,;()/?=&:]{1,128}(?:\s+\.\s*[\p{L}\p{N}_+-]+)*\s*@\s*[\p{L}\p{N}_-]+(?:(?:\s+\.\s*|\.)[\p{L}\p{N}_-]+)*/gu;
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
  if (fullNamePattern) patterns.push(fullNamePattern);

  return (raw: string, redact: (original: string) => string = () => '[redacted]') => {
    const { text, start, end } = detectionText(raw);
    // Hosts and query keys are structural. Screen path segments and values
    // against the decoded copy, including spaces inside a percent-encoded URL.
    const urls = [...raw.matchAll(/\b(?:https?:\/\/|www\.|internal:)[^\s<>"]+/gi)];
    const spans: [number, number][] = [];
    for (const pattern of patterns) {
      if (pattern === address && !text.includes('@')) continue;
      for (const match of text.matchAll(pattern)) {
        const i = match.index;
        const originalStart = start?.[i] ?? i;
        if (pattern === namePattern || pattern === fullNamePattern) {
          const url = urls.find(
            (u) => originalStart >= u.index && originalStart < u.index + u[0].length,
          );
          if (url) {
            const prefix = url[0].slice(0, originalStart - url.index);
            if (/^internal:/i.test(url[0]) || !/[/?#]/.test(prefix.replace(/^https?:\/\//i, '')))
              continue;
            if (
              pattern === namePattern &&
              (/[?&][^=&#]*$/.test(prefix) ||
                (!prefix.includes('?') && /^(?:book|meeting|intro|schedule|call)$/i.test(match[0])))
            )
              continue;
          }
        }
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
  'question_key',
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
