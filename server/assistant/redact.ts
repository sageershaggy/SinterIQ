/*
 * Last line of defence for tool results before they leave IMT for the AI engine. The projections
 * already choose which fields may be sent; this only catches values that slipped through. It walks
 * the JSON and rewrites string values only, so counts, totals and ids are never touched. Unlike
 * safeText (free text), it keeps ordinary URLs such as verified citation pages.
 */

// Secrets that can sit inside a link: provider keys, tokens, and IMT's own one-time links.
const secretPatterns: Array<[RegExp, string]> = [
  // Provider keys (sk-..., sk-proj-...): a long run of letters and digits, not a word slug.
  [
    /\bsk-(?:[A-Za-z0-9]+-){0,3}(?=[A-Za-z0-9_]*\d)[A-Za-z0-9_]{16,}[A-Za-z0-9_-]*/g,
    '[hidden key]',
  ],
  // Google (Gemini) API keys.
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[hidden key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[hidden token]'],
  // Set-password, unsubscribe, open and click links (as in workspace-export).
  [/(\/(?:unsubscribe|e\/[oc]|c)\/|#set-password=)[A-Za-z0-9_-]{20,}/g, '$1[removed]'],
  [/\/f\/[a-f0-9]{64}\.[a-f0-9]{32}/gi, '/f/[removed]'],
  // An email address is personal even inside a link (mailto:, ?email=).
  [/\b[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[hidden email]'],
  // Links that carry a secret in the query string (reset links, signed or tokened URLs).
  [
    // A backslash ends the link too, so a link inside serialised JSON keeps its escaped quote.
    /\bhttps?:\/\/[^\s"\\]*[?&#](?:token|key|sig|signature|code|reset|auth|access_token|password)=[^\s"\\]*/gi,
    '[hidden link]',
  ],
];

const emailPattern = secretPatterns.findIndex(([pattern]) => pattern.source.includes('%40'));

/**
 * Secrets only (keys, tokens, IMT one-time links, tokened URLs), for every text sent to an engine.
 * Contact details are left alone here so the owner-approved inputs (the reply being answered, call
 * briefs) still reach it as approved.
 */
export function redactSecrets(value: string): string {
  let out = value;
  secretPatterns.forEach(([pattern, replacement], i) => {
    if (i !== emailPattern) out = out.replace(pattern, replacement);
  });
  return out;
}

/** The same secret screen for a whole engine request: system text and every message. */
export function screenRequest<T extends { system: string; messages: Array<{ content?: unknown }> }>(
  request: T,
): T {
  return {
    ...request,
    system: redactSecrets(request.system),
    messages: request.messages.map((m) =>
      typeof m.content === 'string' ? { ...m, content: redactSecrets(m.content) } : m,
    ),
  };
}

// Contact details in free text. Never applied inside a link, so citation pages stay intact.
const contactPatterns: Array<[RegExp, string]> = [
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[hidden email]'],
  [/\+\d[\d\s().-]{7,}\d/g, '[hidden phone]'],
  [/\(\d{2,5}\)\s?\d{2,5}[\s.-]?\d{3,5}\b/g, '[hidden phone]'],
  [/(?<![\d-])\d{2,5}[\s.-]\d{2,5}[\s.-]\d{3,5}(?:[\s.-]\d{2,5})?(?![\d-])/g, '[hidden phone]'],
  [/(?<![\d.,])\d{10,13}(?![\d]|[.,]\d)/g, '[hidden phone]'],
];

// Digit groups that are dates or amounts, not phone numbers.
const date = /^(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{4})$/;
const amountAfter = /^\s*(?:[$€£₹¥]|(?:usd|eur|gbp|inr|aed|sar|chf|jpy|cad|aud)\b)/i;
const amountBefore = /(?:[$€£₹¥]|\b(?:usd|eur|gbp|inr|aed|sar|chf|jpy|cad|aud))\s*$/i;
const url = /\bhttps?:\/\/[^\s"<>]+/g;

function contacts(text: string) {
  let out = text;
  for (const [pattern, replacement] of contactPatterns)
    out = out.replace(pattern, (match: string, ...rest: unknown[]) => {
      const offset = rest.find((r) => typeof r === 'number') as number;
      const whole = rest.find((r) => typeof r === 'string' && r.length >= match.length) as string;
      if (date.test(match)) return match;
      if (amountBefore.test(whole.slice(0, offset))) return match;
      if (amountAfter.test(whole.slice(offset + match.length))) return match;
      return replacement;
    });
  return out;
}

export function redactText(value: string): string {
  let out = value;
  for (const [pattern, replacement] of secretPatterns) out = out.replace(pattern, replacement);
  // Contact patterns run only on the text between links.
  let result = '';
  let last = 0;
  for (const match of out.matchAll(url)) {
    result += contacts(out.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return result + contacts(out.slice(last));
}

// A field named for a phone number is hidden whatever its format.
const phoneField = /(?:^|_)(?:phone|mobile|tel|telephone|whatsapp|fax)(?:_|$)/i;

function walk(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        phoneField.test(k) && typeof v === 'string' && /\d/.test(v) ? '[hidden phone]' : walk(v),
      ]),
    );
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
