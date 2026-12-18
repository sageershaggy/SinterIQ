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

export function contactNames(db: DB, lead: Lead) {
  const names = db
    .prepare('SELECT name FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  return [lead.contact_name, ...names];
}

// Apply to an explicit projection only. Never pass a record or an entire voice kit here.
export function screenDraftInput(input: object, names: string[] = []) {
  const terms = [
    ...new Set(
      names.flatMap((n) => [n, ...(n || '').split(/\s+/)]).filter((n) => n?.trim().length >= 2),
    ),
  ];
  const patterns = terms.map((n) => new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'));
  return JSON.parse(
    JSON.stringify(input, (_key, value) => {
      if (typeof value !== 'string') return value;
      let text = stripPersonal(
        value.replace(/\b(?:mailto|tel):[^\s<>]+/gi, '').replace(/[^\s<>@]{1,128}@[^\s<>@]+/g, ''),
      );
      for (const pattern of patterns) text = text.replace(pattern, '[redacted]');
      return text;
    }),
  );
}
