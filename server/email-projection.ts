import { stripPersonal } from './signals';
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

function normalize(value: string) {
  // Decode runs separately so an unrelated malformed percent escape cannot hide an address.
  for (let i = 0; i < 3 && value.includes('%'); i++) {
    value = value.replace(/(?:%[a-f\d]{2})+/gi, (part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return '[redacted]';
      }
    });
  }
  return value.normalize('NFKC').replace(/&(?:commat|#0*64|#x0*40);/gi, '@');
}

// Apply only to projected fields. Contact records and the screening terms stay local.
export function screenDraftInput<T extends object>(input: T, privacy?: ProviderPrivacy): T {
  const terms = new Set(
    privacy?.names.flatMap((n) => normalize(n || '').split(/\s+/)).filter((n) => n.length >= 2),
  );
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [...terms].map(
    (n) => new RegExp('(?<![\\p{L}\\p{M}])' + escape(n) + '(?![\\p{L}\\p{M}])', 'giu'),
  );
  for (const phone of privacy?.phones ?? []) {
    const digits = phone?.replace(/\D/g, '');
    if (digits?.length >= 5) patterns.push(new RegExp(digits.split('').join('[\\s()./–-]*'), 'g'));
  }
  const notes = normalize(privacy?.notes || '').trim();
  if (notes) patterns.unshift(new RegExp(notes.split(/\s+/).map(escape).join('\\s+'), 'giu'));
  return JSON.parse(
    JSON.stringify(input, (_key, value) => {
      if (typeof value !== 'string') return value;
      let text = normalize(value);
      for (const pattern of patterns) text = text.replace(pattern, '[redacted]');
      return stripPersonal(
        text
          .replace(/\b(?:mailto|tel):[^\s<>]+/gi, '')
          .replace(/[^\s<>@]{1,128}@[^\s<>@]+/g, '[redacted]')
          .replace(/\+?\d(?:[ \t()./–-]*\d){6,}/g, (match) =>
            /^\d{4}-\d\d-\d\d$/.test(match) ? match : '[redacted]',
          ),
      );
    }),
  );
}
