/*
 * Last line of defence for tool results before they leave IMT for the AI engine. The projections
 * already choose which fields may be sent; this only catches values that slipped through. It walks
 * the JSON and rewrites string values only, so counts, totals and ids are never touched. Unlike
 * safeText (free text), it keeps ordinary URLs such as verified citation pages.
 */

const patterns: Array<[RegExp, string]> = [
  // Provider keys and bearer tokens.
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[hidden key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[hidden token]'],
  // Links that carry a secret in the query string (reset links, signed or tokened URLs).
  [
    /\bhttps?:\/\/[^\s"]*[?&](?:token|key|sig|signature|code|reset|auth|access_token|password)=[^\s"]*/gi,
    '[hidden link]',
  ],
  // Email addresses.
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[hidden email]'],
  // Phone numbers: an international prefix, or digit groups split by spaces, dots or dashes.
  [/\+\d[\d\s().-]{7,}\d/g, '[hidden phone]'],
  [/(?<![\d-])\d{2,5}[\s.-]\d{2,5}[\s.-]\d{3,5}(?:[\s.-]\d{2,5})?(?![\d-])/g, '[hidden phone]'],
];

export function redactText(value: string): string {
  // Calendar dates (2026-12-21) look like digit groups; protect them first.
  if (/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?$/.test(value)) return value;
  let out = value;
  for (const [pattern, replacement] of patterns)
    out = out.replace(pattern, (match) =>
      /^\d{4}-\d{2}-\d{2}$/.test(match) ? match : replacement,
    );
  return out;
}

function walk(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
  return value;
}

/** Redact a tool result. Content that is not JSON is treated as one string. */
export function redactResult(content: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return redactText(content);
  }
  return JSON.stringify(walk(parsed));
}
