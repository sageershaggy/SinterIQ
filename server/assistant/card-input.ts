import { redactText } from './redact';

// Keep free text for the private card. Only the placeholder needs to make
// the round trip through chat, including on subsequent turns of a thread.
const fields = [
  // The hand-off note is everything after its own "note:", even when it mentions calls or notes.
  // It can start on a later line, after words the person had already typed.
  {
    alias: '[comment]',
    pattern:
      /^\s*(?:please\s+)?(?:give|hand|pass)\b(?:(?!\bnotes?\b)[^\n])*?\bto sales\b(?:(?!\bnotes?\b)[^\n])*?\bnotes?\s*[:=-]\s*([\s\S]+)(?![\s\S])/im,
  },
  { alias: '[call note]', pattern: /\bcall\b.*?\bnotes?\s*[:=-]\s*([\s\S]+)$/i },
  {
    alias: '[comment]',
    pattern:
      /\b(?:comment|note)(?:\s+(?:on|for|to)\s+(?:this |the )?(?:company|lead)(?:\s*#?\d+)?)?\s*[:=-]\s*([\s\S]+)$/i,
  },
  {
    alias: '[task title]',
    pattern:
      /\b(?:rename|edit|set|update|change)\s+(?:the\s+)?(?:title of\s+)?tasks?\s*(?:id\s*)?#?\d+(?:\s+title)?\s*(?:to\s+|[:=]\s*)([\s\S]+)$/i,
  },
  {
    alias: '[task title]',
    pattern:
      /\b(?:create|add)\s+(?:a\s+)?task(?:\s+for\s+(?:company|lead)\s*#?\d+\s+to)?(?:\s*:\s*|\s+)([\s\S]+)$/i,
  },
];

function field(text: string) {
  const found = fields.flatMap(({ alias, pattern }) => {
    const tail = pattern.exec(text)?.[1];
    if (!tail) return [];
    // A second explicit command following a task is outside the title.
    const value =
      alias === '[task title]'
        ? tail.split(/,\s+(?=(?:mark|complete|reopen|delete) task \d+\b)/i, 1)[0]
        : tail;
    return [{ alias, value, start: text.length - tail.length }];
  });
  // Notes run to the end of the message, so the earliest one hides every later one too.
  const notes = found.filter((f) => f.alias !== '[task title]');
  return notes.length ? notes.reduce((a, b) => (b.start < a.start ? b : a)) : found[0];
}

export function cardValue(text: string, value: string, alias: string) {
  const saved = field(text);
  return saved?.alias === alias && value === alias ? saved.value : value;
}

/** A note typed with either wording: "note: …" or "call … notes: …". */
export function noteValue(text: string, value: string) {
  return cardValue(text, cardValue(text, value, '[comment]'), '[call note]');
}

export function intentText(text: string) {
  const saved = field(text);
  return saved
    ? text.slice(0, saved.start) + saved.alias + text.slice(saved.start + saved.value.length)
    : text;
}

export function engineText(text: string) {
  text = intentText(text);
  if (
    /\b(call|deal|opportunity)\b/i.test(text) &&
    /\b(won|lost|value|price|fee|amount|monthly)\b/i.test(text)
  )
    text = text.replace(
      /(?:[$£€₹]|\b(?:usd|eur|gbp|inr|aed|sar|chf|jpy|cad|aud|for|fee|value|amount)\b)\s*[:=]?\s*\d[\d,.]*/gi,
      '[private amount]',
    );
  return redactText(text);
}

export function engineArguments(name: string, raw: string) {
  const key =
    name === 'propose_comment'
      ? 'text'
      : name === 'propose_sales_call_result'
        ? 'note'
        : name === 'propose_task_create' || name === 'propose_task_update'
          ? 'title'
          : null;
  if (!key) return redactText(raw);
  try {
    const args = JSON.parse(raw);
    if (args && typeof args === 'object' && Object.hasOwn(args, key)) args[key] = '[private]';
    return redactText(JSON.stringify(args));
  } catch {
    return '{}';
  }
}
