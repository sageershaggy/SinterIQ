import { parseEmailHtml, type EmailNode, type EmailTag } from './email-html';
import { isDnaField, mergeFieldInfo } from './merge-fields';

export type FirstEmailProblemCode =
  'PLAIN_TEXT' | 'LINKS' | 'TOO_LONG' | 'PLACEHOLDER' | 'ATTACHMENT' | 'MAIL_DOMAIN' | 'SEND_GATE' | 'ADDRESS';

export interface FirstEmailProblem {
  code: FirstEmailProblemCode;
  message: string;
  severity: 'error' | 'warning';
}

export interface FirstEmailCheckInput {
  subject: string;
  previewText?: string;
  text: string;
  html: string | null;
  attachments: number;
  inline_images: number;
  designed: boolean;
}

export const firstEmailMaxWords = 80;
export const defaultSubjectMaxLength = 70;
export const defaultFirstEmailRules = {
  first_email_max_words: firstEmailMaxWords,
  subject_max_length: defaultSubjectMaxLength,
  first_email_allow_links: false,
  first_email_plain_text: true,
};
export type FirstEmailRules = typeof defaultFirstEmailRules;

const aiPlaceholderLeftover = /\b(?:your\s+name|insert|lorem\s+ipsum|xx+|tbd)\b/i;
const validMergeTagPattern = /\{\{\s*[a-z0-9_]{1,40}(?:\|[^{}\r\n]{0,80})?\s*\}\}/gi;
const singleBracePlaceholderWords = new Set([
  'name',
  'firstname',
  'lastname',
  'fullname',
  'surname',
  'email',
  'phone',
  'role',
  'title',
  'position',
  'company',
  'industry',
  'sector',
  'vertical',
  'city',
  'country',
  'state',
  'region',
  'location',
  'website',
  'domain',
  'link',
  'url',
  'service',
  'product',
  'offer',
  'brand',
  'client',
  'customer',
  'prospect',
  'lead',
  'recipient',
  'sender',
  'author',
  'owner',
  'team',
  'department',
  'organization',
  'organisation',
  'business',
  'firm',
  'agency',
  'competitor',
  'greeting',
  'opportunity',
  'observation',
  'pain',
  'goal',
  'metric',
  'result',
  'benefit',
  'reason',
  'date',
  'day',
  'month',
  'year',
  'time',
  'topic',
  'subject',
  'placeholder',
  'template',
  'blank',
]);

const knownField = (word: string) => word in mergeFieldInfo || isDnaField(word);
const hasLeftover = (inner: string) => aiPlaceholderLeftover.test(inner.replace(/_/g, ' '));

function isSingleBracePlaceholder(inner: string): boolean {
  if (hasLeftover(inner)) return true;
  const trimmed = inner.trim();
  if (!/\p{L}/u.test(trimmed)) return false;
  if (/^[\p{L}\p{N}_-]+$/u.test(trimmed)) {
    if (/[_-]/.test(trimmed) || /^\p{Lu}\p{L}+$/u.test(trimmed)) return true;
    const lower = trimmed.toLowerCase();
    return knownField(lower) || singleBracePlaceholderWords.has(lower);
  }
  // A fallback, a choice, or a note in words. A short list such as {a, b} is not one.
  return /[|/]/.test(trimmed) || (/\s/.test(trimmed) && /\p{L}{3}/u.test(trimmed));
}

/** Code and data, such as {"id": 42}, { x = 1; } or a block that opens and closes on its own line. */
function isBracedCode(value: string, open: number, close: number): boolean {
  const head = value.slice(open + 1, Math.min(close, open + 201));
  const tail = value.slice(Math.max(open + 1, close - 60), close);
  return (
    /^\s*(["'])[^"'\r\n]{0,80}\1\s*:/.test(head) ||
    /^\s*[\w-]{1,40}\s*:\s*(?:[^\s;]{1,80}\s*$|[^;\r\n]{1,80};)/.test(head) ||
    /[=;]\s*$/.test(tail) ||
    /^[^\r\n]{0,80}(?:=>|[^=]=[^=])/.test(head) ||
    (/^[ \t]*\r?\n/.test(head) && /\n[ \t]*$/.test(tail))
  );
}

/** Long text in square brackets is often an ordinary aside, so it needs a sign of being a prompt. */
function isBracketPlaceholder(inner: string): boolean {
  if (/https?:|mailto:|@/i.test(inner)) return false;
  if (!/\p{L}/u.test(inner)) return false;
  return (
    inner.length <= 40 ||
    hasLeftover(inner) ||
    /\s\/\s|\||\be\.\s?g\.|\bfor example\b/i.test(inner) ||
    /^\s*(?:a |an |the |one )?(?:specific|relevant|add|mention|describe|reference|personali[sz]ed?|choose|pick|write|include|observation|your|their|name of|company)\b/i.test(
      inner,
    )
  );
}

/**
 * Finds unfilled placeholder shapes in plain text, in order and without duplicates:
 * single-brace {company}, square-bracket [Your name] and [choice A / choice B] up to 300 chars,
 * double-bracket [[x]], angle-bracket <First name> and <<name>>, percent %NAME%, standalone
 * XXX / Lorem ipsum, left-over or half-deleted merge fields ("Hi {Acme,", "Hi {{contact_name}, ",
 * "{{company}"), and (when allowMergeTags is false) unresolved {{merge}} tags. Ignores URLs,
 * email addresses, markdown link labels, numeric footnotes like [1], and balanced braces in
 * ordinary technical text such as {id}.
 */
export function unfilledPlaceholders(
  value: string,
  options?: { allowMergeTags?: boolean },
): string[] {
  if (!value) return [];
  const allowMergeTags = options?.allowMergeTags ?? true;

  // One mark per character, so that a long email is read once and not once per match.
  const URL = 1;
  const TAKEN = 2;
  const marks = new Uint8Array(value.length);
  const hits: Array<{ index: number; match: string }> = [];
  const insideUrl = (start: number, end: number) => {
    for (let i = start; i < end; i++) if (marks[i] !== URL) return false;
    return true;
  };
  const taken = (start: number, end: number) => {
    for (let i = start; i < end; i++) if (marks[i] === TAKEN) return true;
    return false;
  };
  const add = (index: number, match: string) => {
    const end = index + match.length;
    if (insideUrl(index, end) || taken(index, end)) return;
    marks.fill(TAKEN, index, end);
    hits.push({ index, match });
  };

  for (const m of value.matchAll(/https?:\/\/[^\s<>()"']+/gi)) {
    const cleaned = m[0].replace(/[.,;:!?]+$/, '');
    marks.fill(URL, m.index, m.index + cleaned.length);
  }
  for (const m of value.matchAll(/\[[^\[\]\r\n]+\]\(((?:https?:|mailto:)[^\s)]+)\)/gi)) {
    const target = m[0].lastIndexOf('(' + m[1]);
    if (target >= 0) marks.fill(URL, m.index + target, m.index + m[0].length);
  }

  for (const m of value.matchAll(validMergeTagPattern)) {
    if (insideUrl(m.index, m.index + m[0].length)) continue;
    // {{contact_first_name|[First name]}} would put the prompt itself in the email.
    const unfinished = /\|[^{}]*\[[^\]]*\p{L}/u.test(m[0]) || hasLeftover(m[0].split('|')[0]);
    if (allowMergeTags && !unfinished) marks.fill(TAKEN, m.index, m.index + m[0].length);
    else add(m.index, m[0]);
  }
  for (const m of value.matchAll(/\{\{([^{}\r\n]{0,120})\}\}/g)) add(m.index, m[0]);

  // Pair the braces that are left. Code is set aside before anything in it is read as a prompt.
  const opens: number[] = [];
  const stray: number[] = [];
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if ((ch !== '{' && ch !== '}') || marks[i]) continue;
    if (ch === '{') opens.push(i);
    else if (opens.length) pairs.push([opens.pop()!, i]);
    else stray.push(i);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  let codeEnd = -1;
  const notCode = pairs.filter(([open, close]) => {
    if (open < codeEnd) return false;
    if (!isBracedCode(value, open, close)) return true;
    marks.fill(TAKEN, open, close + 1);
    codeEnd = close;
    return false;
  });

  // Half-deleted merge tags with mismatched braces: {{contact_name} or {contact_name}}
  for (const m of value.matchAll(/\{\{[^{}\r\n]{1,120}\}(?!\})/g)) add(m.index, m[0]);
  for (const m of value.matchAll(/(?<!\{)\{[^{}\r\n]{1,120}\}\}/g)) add(m.index, m[0]);

  for (const m of value.matchAll(/\[\[([^\[\]\r\n]{1,300})\]\]/g)) {
    if (isBracketPlaceholder(m[1])) add(m.index, m[0]);
  }
  for (const m of value.matchAll(/<<([^<>\r\n@]{1,120})>>/g)) {
    const inner = m[1];
    if ((inner.length <= 40 && /\p{L}/u.test(inner)) || hasLeftover(inner)) add(m.index, m[0]);
  }
  for (const m of value.matchAll(/(?<!\[)\[([^\[\]\r\n]{1,300})\](?!\])(?!\((?:http|mailto:))/gi)) {
    if (isBracketPlaceholder(m[1])) add(m.index, m[0]);
  }

  const wordPart = /[\p{L}\p{N}_|-]/u;
  const strayOpen = (open: number) => {
    let end = open + 1;
    while (value[end] === '{' && !marks[end]) end++;
    const from = end;
    while (end < value.length && end - from < 40 && !marks[end] && wordPart.test(value[end])) end++;
    add(open, value.slice(open, end));
  };
  const strayClose = (close: number) => {
    let end = close + 1;
    while (value[end] === '}' && !marks[end]) end++;
    let start = close;
    while (start > 0 && close - start < 40 && !marks[start - 1] && wordPart.test(value[start - 1]))
      start--;
    add(start, value.slice(start, end));
  };
  for (const [open, close] of notCode) {
    if (marks[open] || marks[close]) continue;
    const inner = close - open <= 301 ? value.slice(open + 1, close) : '';
    if (inner && !/[{}\r\n]/.test(inner)) {
      const before = value[open - 1];
      const technical =
        before === '/' ||
        (before === '$' &&
          !knownField(inner.trim().toLowerCase()) &&
          !singleBracePlaceholderWords.has(inner.trim().toLowerCase().replace(/_/g, '')));
      if (!technical && isSingleBracePlaceholder(inner)) add(open, value.slice(open, close + 1));
    } else if (close - open > 1) {
      // Two half-deleted fields far apart are not a pair.
      strayOpen(open);
      strayClose(close);
    }
  }
  for (const open of opens) if (!marks[open]) strayOpen(open);
  for (const close of stray) if (!marks[close]) strayClose(close);

  for (const m of value.matchAll(/(?<!<)<([^<>\r\n@]{1,120})>(?!>)/g)) {
    const inner = m[1];
    const standard = /^[A-Z][A-Za-z0-9_-]+(?:\s+[A-Za-z0-9_-]+){0,3}$/.test(inner);
    if (standard || aiPlaceholderLeftover.test(inner)) add(m.index ?? 0, m[0]);
  }

  for (const m of value.matchAll(
    /(?<![A-Za-z0-9])%([A-Za-z][A-Za-z0-9_-]{0,39})%(?![A-Za-z0-9])/g,
  )) {
    add(m.index ?? 0, m[0]);
  }

  for (const m of value.matchAll(/\bX{3,}\b/gi)) {
    add(m.index ?? 0, m[0]);
  }

  for (const m of value.matchAll(/\blorem\s+ipsum\b/gi)) {
    add(m.index ?? 0, m[0]);
  }

  hits.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const hit of hits) {
    if (!seen.has(hit.match)) {
      seen.add(hit.match);
      ordered.push(hit.match);
    }
  }
  return ordered;
}

/**
 * Finds unfilled placeholders in merged text, including any unresolved {{merge}} tags.
 * Reuses unfilledPlaceholders so placeholder detection stays in one place.
 */
export function findPlaceholders(value: string, options?: { allowMergeTags?: boolean }): string[] {
  return unfilledPlaceholders(value, { allowMergeTags: options?.allowMergeTags ?? false });
}

const blockTags = new Set<EmailTag>(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote']);

/** Merged author text, before adding quote markers, link targets or image brackets. */
export function authorText(nodes: EmailNode[]): string {
  const chunks: string[] = [];
  const inlineText = (list: EmailNode[]): string =>
    list
      .map((node) => {
        if (node.type === 'text') return node.text.replace(/\u00a0/g, ' ');
        if (node.tag === 'br') return '\n';
        if (node.tag === 'img') return node.alt ? '\n' + node.alt + '\n' : '\n';
        return inlineText(node.children);
      })
      .join('');
  const walk = (list: EmailNode[]) => {
    let inlineBuf: EmailNode[] = [];
    const flush = () => {
      if (!inlineBuf.length) return;
      chunks.push(inlineText(inlineBuf));
      inlineBuf = [];
    };
    for (const node of list) {
      if (node.type === 'element' && blockTags.has(node.tag)) {
        flush();
        walk(node.children);
      } else {
        inlineBuf.push(node);
      }
    }
    flush();
  };
  walk(nodes);
  return chunks.join('\n');
}

export function unfilledPlaceholdersInNodes(
  nodes: EmailNode[],
  options?: { allowMergeTags?: boolean },
): string[] {
  return unfilledPlaceholders(authorText(nodes), options);
}

/** Counts every <img> element in a parsed email body tree. */
export function countImagesInNodes(nodes: EmailNode[]): number {
  let count = 0;
  const walk = (list: EmailNode[]) => {
    for (const node of list) {
      if (node.type !== 'element') continue;
      if (node.tag === 'img') count++;
      walk(node.children);
    }
  };
  walk(nodes);
  return count;
}

/**
 * Counts words in an email body: a whitespace-separated token containing at least one
 * letter or digit. A template merge tag like {{contact_first_name|first name}} counts as
 * one word.
 */
export function countWords(text: string): number {
  if (!text) return 0;
  const normalized = text.replace(/\{\{[^}\r\n]+\}\}/g, 'MERGEWORD');
  let count = 0;
  for (const token of normalized.split(/\s+/)) {
    if (token && /[\p{L}\p{N}]/u.test(token)) count++;
  }
  return count;
}

const schemeUrlPattern = /\b[a-z][a-z0-9+.-]{1,15}:\/\/\S+/i;
const wwwUrlPattern = /(?:^|[\s([{"'<>])www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;
const bareDomainPattern =
  /(?<![@\w/.-])\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|co|ai|app|dev|edu|gov|info|biz|me|tv|gg|ly|us|uk|de|fr|nl|es|it|ca|au|ae|in|sg|ch|se|no|dk|fi|be|at|pl|cz|ie|jp|cn|eu|sa|qa|kw|bh|om|eg|za|nz|br|mx|tech|cloud|digital|agency|studio|solutions|services|consulting|design|group|global|online|site|store|shop|world|pro|xyz|example)(?:\.[a-z]{2})?\b/i;
const rawFormattingTagPattern =
  /<\/?(?:strong|b|em|i|u|ul|ol|li|h[1-6]|blockquote|table|tr|td|th|hr|pre|code|font|span)(?:\s[^>]*)?>/i;
const rawAnchorTagPattern = /<a(?:\s[^>]*)?>/i;
const rawImgTagPattern = /<img(?:\s[^>]*)?>/i;

function inspectHtml(html: string | null) {
  let hasFormattingTag = false;
  let hasAnchorTag = false;
  let hasImgTag = false;
  let parsedNodes: EmailNode[] = [];
  if (html && html.trim()) {
    parsedNodes = parseEmailHtml(html);
    const walk = (list: EmailNode[]) => {
      for (const node of list) {
        if (node.type !== 'element') continue;
        if (node.tag === 'a') hasAnchorTag = true;
        else if (node.tag === 'img') hasImgTag = true;
        else if (node.tag !== 'p' && node.tag !== 'br') hasFormattingTag = true;
        walk(node.children);
      }
    };
    walk(parsedNodes);
    if (rawAnchorTagPattern.test(html)) hasAnchorTag = true;
    if (rawImgTagPattern.test(html)) hasImgTag = true;
    if (rawFormattingTagPattern.test(html)) hasFormattingTag = true;
  }
  return { parsedNodes, hasFormattingTag, hasAnchorTag, hasImgTag };
}

/** Checks only for unfilled placeholders (used on every email, first or follow-up). */
export function placeholderProblems(
  input: { subject: string; text: string; html: string | null; previewText?: string },
  options?: { allowMergeTags?: boolean },
): FirstEmailProblem[] {
  const allowMergeTags = options?.allowMergeTags ?? false;
  const opts = { allowMergeTags };
  const { parsedNodes, hasImgTag } = inspectHtml(input.html);
  const found = new Set<string>();
  for (const p of findPlaceholders(input.subject || '', opts)) found.add(p);
  if (input.previewText) {
    for (const p of findPlaceholders(input.previewText, opts)) found.add(p);
  }
  if (parsedNodes.length) {
    for (const p of unfilledPlaceholdersInNodes(parsedNodes, opts)) found.add(p);
  }
  // When an HTML body contains <img>, emailText bracket-wraps alt text ([alt]), so rely on
  // unfilledPlaceholdersInNodes for the body to avoid false positives on image alt text.
  if (!hasImgTag) {
    for (const p of findPlaceholders(input.text || '', opts)) found.add(p);
  }
  const first = [...found][0];
  return first
    ? [{ code: 'PLACEHOLDER', severity: 'error', message: `Fill in ${first} before sending.` }]
    : [];
}

/**
 * Evaluates all first-email guard rules on the merged subject and body (never signature or
 * footer). Pass allowMergeTags: true when checking an unmerged step 1 template.
 */
export function firstEmailProblems(
  input: FirstEmailCheckInput,
  options?: { allowMergeTags?: boolean; rules?: Partial<FirstEmailRules> },
): FirstEmailProblem[] {
  const rules = { ...defaultFirstEmailRules, ...options?.rules };
  const problems: FirstEmailProblem[] = [];
  const { parsedNodes, hasFormattingTag, hasAnchorTag, hasImgTag } = inspectHtml(input.html);
  const allowMergeTags = options?.allowMergeTags ?? false;
  const opts = { allowMergeTags };

  // 1. PLACEHOLDER (subject + preview text + body)
  const found = new Set<string>();
  for (const p of findPlaceholders(input.subject || '', opts)) found.add(p);
  if (input.previewText) {
    for (const p of findPlaceholders(input.previewText, opts)) found.add(p);
  }
  if (parsedNodes.length) {
    for (const p of unfilledPlaceholdersInNodes(parsedNodes, opts)) found.add(p);
  }
  if (!hasImgTag) {
    for (const p of findPlaceholders(input.text || '', opts)) found.add(p);
  }
  const firstPlaceholder = [...found][0];
  if (firstPlaceholder) {
    problems.push({
      code: 'PLACEHOLDER',
      severity: 'error',
      message: `Fill in ${firstPlaceholder} before sending.`,
    });
  }

  // 2. ATTACHMENT (attachments or inline images)
  if (
    input.attachments > 0 ||
    (rules.first_email_plain_text && (input.inline_images > 0 || hasImgTag))
  ) {
    problems.push({
      code: 'ATTACHMENT',
      severity: 'error',
      message: rules.first_email_plain_text
        ? 'A first email has no attachments or images.'
        : 'A first email has no attachments.',
    });
  }

  // 3. LINKS (<a>, <img>, scheme://, www. -> error; bare domain -> warning)
  const bodyText = input.text || '';
  const hasLinkError =
    hasAnchorTag ||
    (rules.first_email_plain_text && hasImgTag) ||
    schemeUrlPattern.test(bodyText) ||
    wwwUrlPattern.test(bodyText);
  if (!rules.first_email_allow_links && hasLinkError) {
    problems.push({
      code: 'LINKS',
      severity: 'error',
      message: 'A first email has no links. Add the link in your second email.',
    });
  } else if (!rules.first_email_allow_links && bareDomainPattern.test(bodyText)) {
    problems.push({
      code: 'LINKS',
      severity: 'warning',
      message: 'This looks like a web address. Add links in your second email.',
    });
  }

  // 4. PLAIN_TEXT (block design or formatting tags beyond p and br)
  if (rules.first_email_plain_text && (input.designed || hasFormattingTag)) {
    problems.push({
      code: 'PLAIN_TEXT',
      severity: 'error',
      message: 'A first email is plain text. Remove the formatting.',
    });
  }

  // 5. TOO_LONG
  const limit = rules.first_email_max_words;
  const words = countWords(bodyText);
  if (words >= limit) {
    problems.push({
      code: 'TOO_LONG',
      severity: 'error',
      message: `Under ${limit} words please. This one is ${words}.`,
    });
  }

  return problems;
}
