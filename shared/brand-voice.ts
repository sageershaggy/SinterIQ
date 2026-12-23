import {
  emailText,
  parseEmailHtml,
  serializeEmailHtml,
  type EmailNode,
} from './email-html';

export const MAX_TONE_RULES = 5;
export const MAX_PROOF_POINTS = 8;
export const MAX_BANNED_PHRASES = 30;

export interface BrandProofPoint {
  claim: string;
  source_note: string;
}

export interface BrandVoiceKit {
  tone_rules: string[];
  proof_points: BrandProofPoint[];
  banned_phrases: string[];
}

export interface VoiceKitFlags {
  removed_banned_phrases: string[];
  flagged_numbers: string[];
}

export const EMPTY_VOICE_KIT: BrandVoiceKit = {
  tone_rules: [],
  proof_points: [],
  banned_phrases: [],
};

export function emptyVoiceKit(): BrandVoiceKit {
  return { tone_rules: [], proof_points: [], banned_phrases: [] };
}

export function hasVoiceKitContent(kit: BrandVoiceKit | null | undefined): boolean {
  if (!kit) return false;
  return (
    kit.tone_rules.length > 0 ||
    kit.proof_points.length > 0 ||
    kit.banned_phrases.length > 0
  );
}

export function parseVoiceKitJson(raw: string | null | undefined): BrandVoiceKit {
  if (!raw || !raw.trim()) return emptyVoiceKit();
  try {
    const parsed = JSON.parse(raw) as Partial<BrandVoiceKit>;
    const tone_rules = Array.isArray(parsed.tone_rules)
      ? parsed.tone_rules
          .filter((item): item is string => typeof item === 'string')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, MAX_TONE_RULES)
      : [];
    const proof_points = Array.isArray(parsed.proof_points)
      ? parsed.proof_points
          .filter(
            (item): item is BrandProofPoint =>
              Boolean(item) &&
              typeof item.claim === 'string' &&
              typeof item.source_note === 'string' &&
              item.claim.trim().length > 0 &&
              item.source_note.trim().length > 0,
          )
          .map((item) => ({
            claim: item.claim.trim(),
            source_note: item.source_note.trim(),
          }))
          .slice(0, MAX_PROOF_POINTS)
      : [];
    const banned_phrases = Array.isArray(parsed.banned_phrases)
      ? parsed.banned_phrases
          .filter((item): item is string => typeof item === 'string')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, MAX_BANNED_PHRASES)
      : [];
    return { tone_rules, proof_points, banned_phrases };
  } catch {
    return emptyVoiceKit();
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPhraseRegex(phrase: string): RegExp {
  const clean = phrase.trim();
  const escaped = escapeRegExp(clean).replace(/\s+/g, '\\s+');
  const startBoundary = /^[A-Za-z0-9_]/.test(clean) ? '(?<![A-Za-z0-9_])' : '';
  const endBoundary = /[A-Za-z0-9_]$/.test(clean) ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'gi');
}

function cleanSpacing(value: string): string {
  return value
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .replace(/^ +| +$/gm, '')
    .trim();
}

/**
 * Strips banned phrases (case-insensitive, longest-first) from plain text and returns
 * the cleaned text plus the list of matched phrases.
 */
export function stripBannedPhrasesFromText(
  text: string,
  bannedPhrases: readonly string[],
): { text: string; removed: string[] } {
  if (!text || !bannedPhrases.length) return { text, removed: [] };
  const sorted = [...new Set(bannedPhrases.map((p) => p.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  let out = text;
  const removed: string[] = [];
  for (const phrase of sorted) {
    const re = buildPhraseRegex(phrase);
    if (re.test(out)) {
      removed.push(phrase);
      re.lastIndex = 0;
      out = out.replace(re, ' ');
    }
  }
  return { text: removed.length ? cleanSpacing(out) : out, removed };
}

/**
 * Strips banned phrases only from text nodes of allowlisted email HTML, leaving tags,
 * attributes and URLs untouched.
 */
export function stripBannedPhrasesFromHtml(
  html: string,
  bannedPhrases: readonly string[],
  projectId?: number,
): { html: string; removed: string[] } {
  if (!html || !bannedPhrases.length) return { html, removed: [] };
  const sorted = [...new Set(bannedPhrases.map((p) => p.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  const nodes = parseEmailHtml(html, { projectId });
  const removedSet = new Set<string>();

  // Build one visible string across inline tags and map matches back to their original
  // nodes. Spaces keep indices stable during subsequent matches and leave attributes alone.
  const spans: { node: Extract<EmailNode, { type: 'text' }>; start: number }[] = [];
  let visible = '';
  function walk(list: EmailNode[]) {
    for (const node of list) {
      if (node.type === 'text') {
        spans.push({ node, start: visible.length });
        visible += node.text;
      } else {
        const block = ['br', 'p', 'div', 'li', 'blockquote', 'h1', 'h2', 'h3'].includes(node.tag);
        if (block) visible += '\n';
        walk(node.children);
        if (block) visible += '\n';
      }
    }
  }
  walk(nodes);
  let previous;
  do {
    previous = visible;
    for (const phrase of sorted) {
      visible = visible.replace(buildPhraseRegex(phrase), (match) => {
        removedSet.add(phrase);
        return ' '.repeat(match.length);
      });
    }
  } while (previous !== visible);
  for (const { node, start } of spans) {
    node.text = visible.slice(start, start + node.text.length).replace(/[ \t]{2,}/g, ' ');
  }
  if (!removedSet.size) return { html, removed: [] };
  return {
    html: serializeEmailHtml(nodes),
    removed: [...removedSet],
  };
}

/**
 * Normalizes a numeric token for comparison across punctuation differences
 * (e.g., "$5,000" -> "5000", "40%" -> "40", "3.5x" -> "3.5").
 */
export function normalizeNumberToken(token: string): string {
  const stripped = token
    .replace(/^[$€£¥₹]+/, '')
    .replace(/[,_\s]/g, '')
    .replace(/(?:%|x|k|m|b|\+|st|nd|rd|th)$/i, '')
    .trim();
  const num = Number(stripped);
  return Number.isFinite(num) ? String(num) : stripped.toLowerCase();
}

const URL_STRIP_RE = /https?:\/\/\S+|mailto:\S+/gi;
const MERGE_TAG_STRIP_RE = /\{\{[^}]+\}\}/g;
const NUMBER_TOKEN_RE =
  /(?:[$€£¥₹]\s*)?(?<![A-Za-z0-9_])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:%|x|k|m|b|\+)?(?![A-Za-z0-9_])|(?:[$€£¥₹]\s*)?(?<![A-Za-z0-9_])\d+(?:\.\d+)?(?:%|x|k|m|b|\+|st|nd|rd|th)?(?![A-Za-z0-9_])/gi;

/**
 * Extracts visible numeric tokens from plain text after removing URLs and merge tags.
 */
export function extractNumericTokens(text: string): string[] {
  if (!text) return [];
  const clean = text.replace(URL_STRIP_RE, ' ').replace(MERGE_TAG_STRIP_RE, ' ');
  const matches: string[] = [];
  for (const m of clean.matchAll(NUMBER_TOKEN_RE)) {
    const raw = m[0].trim();
    if (raw) matches.push(raw);
  }
  return matches;
}

/**
 * Finds numbers used in a draft that do not appear in the brand voice kit or the company's
 * verified facts. Returns unique display tokens for human review.
 */
export function findUnverifiedNumbers(
  draftTexts: readonly string[],
  allowedTexts: readonly string[],
): string[] {
  const allowedNormalized = new Set<string>();
  const allowedRaw = new Set<string>();
  for (const src of allowedTexts) {
    for (const token of extractNumericTokens(src)) {
      allowedRaw.add(token.toLowerCase());
      allowedNormalized.add(normalizeNumberToken(token));
    }
  }

  const flagged: string[] = [];
  const seen = new Set<string>();
  for (const part of draftTexts) {
    for (const token of extractNumericTokens(part)) {
      const norm = normalizeNumberToken(token);
      if (allowedRaw.has(token.toLowerCase()) || allowedNormalized.has(norm)) continue;
      if (!seen.has(token)) {
        seen.add(token);
        flagged.push(token);
      }
    }
  }
  return flagged;
}

/** Dashes AI likes and people rarely type, in text only: links and other attributes stay as they are. */
export const plainDashes = (text: string) =>
  text.replace(/(^|>)([^<]+)/g, (_, start: string, words: string) =>
    start +
    words
      .replace(/(\d)\s*[–—]\s*(?=\d)/g, '$1-')
      .replace(/\s*(?:—|&mdash;)\s*|\s+(?:–|&ndash;)\s+/g, ', '),
  );

/**
 * Applies the brand voice kit to a draft AI wrote (subject + html or plain text):
 * 1. Removes banned phrases from subject and body (text nodes only for HTML) and records them.
 * 2. Replaces the long dashes that give AI writing away.
 * 3. Flags any number not present in the kit's proof points/tone rules or the verified facts.
 */
export function enforceVoiceKitOnEmail(options: {
  subject?: string;
  html?: string;
  text?: string;
  projectId?: number;
  kit: BrandVoiceKit;
  verifiedFacts: readonly string[];
}): {
  subject: string;
  html: string;
  text: string;
  flags: VoiceKitFlags;
} {
  const kit = options.kit;
  const removed = new Set<string>();

  let subject = plainDashes(options.subject ?? '');
  if (subject && kit.banned_phrases.length) {
    const res = stripBannedPhrasesFromText(subject, kit.banned_phrases);
    subject = res.text;
    res.removed.forEach((p) => removed.add(p));
  }

  let html = plainDashes(options.html ?? '');
  if (html && kit.banned_phrases.length) {
    const res = stripBannedPhrasesFromHtml(html, kit.banned_phrases, options.projectId);
    html = res.html;
    res.removed.forEach((p) => removed.add(p));
  }

  let plain = plainDashes(options.text ?? '');
  if (plain && kit.banned_phrases.length) {
    const res = stripBannedPhrasesFromText(plain, kit.banned_phrases);
    plain = res.text;
    res.removed.forEach((p) => removed.add(p));
  }

  const bodyForNumbers = html
    ? emailText(parseEmailHtml(html, { projectId: options.projectId }))
    : plain;

  const allowedTexts: string[] = [
    ...kit.tone_rules,
    ...kit.proof_points.map((p) => p.claim),
    ...options.verifiedFacts,
  ];

  const flagged_numbers = findUnverifiedNumbers([subject, bodyForNumbers], allowedTexts);

  return {
    subject,
    html,
    text: plain,
    flags: {
      removed_banned_phrases: [...removed],
      flagged_numbers,
    },
  };
}
