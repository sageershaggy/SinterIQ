import { parseEmailHtml, type EmailNode, type EmailTag } from './email-html';
import { isDnaField, mergeFieldInfo } from './merge-fields';

export type FirstEmailProblemCode =
  | 'PLAIN_TEXT'
  | 'LINKS'
  | 'TOO_LONG'
  | 'PLACEHOLDER'
  | 'ATTACHMENT'
  | 'MAIL_DOMAIN';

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

function isSingleBracePlaceholder(inner: string): boolean {
  if (aiPlaceholderLeftover.test(inner)) return true;
  if (inner.length > 40 || !/^[A-Za-z0-9 _-]+$/.test(inner) || !/[A-Za-z]/.test(inner)) {
    return false;
  }
  const trimmed = inner.trim();
  if (/[ _-]/.test(trimmed)) return true;
  if (/^[A-Z][A-Za-z]{1,39}$/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return lower in mergeFieldInfo || isDnaField(lower) || singleBracePlaceholderWords.has(lower);
}

/**
 * Finds unfilled placeholder shapes in plain text, in order and without duplicates:
 * single-brace {company}, square-bracket [Your name] and [choice A / choice B] up to 120 chars,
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

  const urlSpans: Array<[number, number]> = [];
  for (const m of value.matchAll(/https?:\/\/[^\s<>()"']+/gi)) {
    const start = m.index ?? 0;
    const cleaned = m[0].replace(/[.,;:!?]+$/, '');
    urlSpans.push([start, start + cleaned.length]);
  }
  for (const m of value.matchAll(/\[[^\[\]\r\n]+\]\(((?:https?:|mailto:)[^\s)]+)\)/gi)) {
    const fullStart = m.index ?? 0;
    const targetOffset = m[0].lastIndexOf('(' + m[1]);
    if (targetOffset >= 0) {
      urlSpans.push([fullStart + targetOffset, fullStart + m[0].length]);
    }
  }
  const insideUrl = (start: number, end: number) =>
    urlSpans.some(([uStart, uEnd]) => start >= uStart && end <= uEnd);

  const validMergeSpans: Array<[number, number]> = [];
  const hits: Array<{ index: number; end: number; match: string }> = [];
  const overlapsHit = (start: number, end: number) =>
    hits.some((h) => start < h.end && end > h.index);
  const overlapsValidMerge = (start: number, end: number) =>
    validMergeSpans.some(([mStart, mEnd]) => start < mEnd && end > mStart);
  const add = (index: number, match: string) => {
    const end = index + match.length;
    if (!insideUrl(index, end) && !overlapsValidMerge(index, end) && !overlapsHit(index, end)) {
      hits.push({ index, end, match });
    }
  };

  for (const m of value.matchAll(validMergeTagPattern)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (insideUrl(start, end)) continue;
    if (allowMergeTags) {
      validMergeSpans.push([start, end]);
    } else {
      add(start, m[0]);
    }
  }

  for (const m of value.matchAll(/\{\{([^{}\r\n]{0,120})\}\}/g)) {
    add(m.index ?? 0, m[0]);
  }

  // Half-deleted merge tags with mismatched double/single braces: {{contact_name} or {contact_name}}
  for (const m of value.matchAll(/\{\{[^{}\r\n]{1,120}\}(?!\})/g)) {
    add(m.index ?? 0, m[0]);
  }
  for (const m of value.matchAll(/(?<!\{)\{[^{}\r\n]{1,120}\}\}/g)) {
    add(m.index ?? 0, m[0]);
  }

  for (const m of value.matchAll(/\[\[([^\[\]\r\n]{1,120})\]\]/g)) {
    const inner = m[1];
    if (/http/i.test(inner)) continue;
    const standard = inner.length <= 120 && /\p{L}/u.test(inner);
    if (standard || aiPlaceholderLeftover.test(inner)) add(m.index ?? 0, m[0]);
  }

  for (const m of value.matchAll(/<<([^<>\r\n@]{1,120})>>/g)) {
    const inner = m[1];
    const standard = inner.length <= 40 && /\p{L}/u.test(inner);
    if (standard || aiPlaceholderLeftover.test(inner)) add(m.index ?? 0, m[0]);
  }

  for (const m of value.matchAll(/(?<!\[)\[([^\[\]\r\n]{1,120})\](?!\])(?!\((?:http|mailto:))/gi)) {
    const inner = m[1];
    if (/http/i.test(inner)) continue;
    const standard = inner.length <= 120 && /\p{L}/u.test(inner);
    if (standard || aiPlaceholderLeftover.test(inner)) add(m.index ?? 0, m[0]);
  }

  // Scan remaining braces for single-brace placeholders and stray/unclosed braces.
  const isCoveredIndex = (idx: number) =>
    insideUrl(idx, idx + 1) ||
    overlapsValidMerge(idx, idx + 1) ||
    overlapsHit(idx, idx + 1);

  const unmatchedCloseToken = (closeStart: number, closeEnd: number) => {
    let start = closeStart;
    while (
      start > 0 &&
      closeStart - start < 40 &&
      /[A-Za-z0-9_|-]/.test(value[start - 1]) &&
      !isCoveredIndex(start - 1)
    ) {
      start--;
    }
    add(start, value.slice(start, closeEnd));
  };
  const unmatchedOpenToken = (openStart: number, openEnd: number) => {
    let end = openEnd;
    while (
      end < value.length &&
      end - openEnd < 40 &&
      /[A-Za-z0-9_|-]/.test(value[end]) &&
      !isCoveredIndex(end)
    ) {
      end++;
    }
    add(openStart, value.slice(openStart, end));
  };

  const openStack: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (isCoveredIndex(i)) continue;
    const ch = value[i];
    if (ch === '{') {
      openStack.push(i);
    } else if (ch === '}') {
      if (openStack.length > 0) {
        const openIdx = openStack[openStack.length - 1];
        const between = value.slice(openIdx + 1, i);
        const spansNewlineWithoutCode =
          /[\r\n]/.test(between) && !/[:";=()]/.test(between);
        if (spansNewlineWithoutCode) {
          unmatchedCloseToken(i, i + 1);
          continue;
        }
        openStack.pop();
        if (
          between.length >= 1 &&
          between.length <= 120 &&
          !/[{}'\r\n]/.test(between) &&
          !(openIdx > 0 && (value[openIdx - 1] === '/' || value[openIdx - 1] === '$')) &&
          isSingleBracePlaceholder(between)
        ) {
          add(openIdx, value.slice(openIdx, i + 1));
        }
      } else {
        let closeEnd = i + 1;
        while (closeEnd < value.length && value[closeEnd] === '}' && !isCoveredIndex(closeEnd)) {
          closeEnd++;
        }
        unmatchedCloseToken(i, closeEnd);
        i = closeEnd - 1;
      }
    }
  }
  for (let s = 0; s < openStack.length; s++) {
    const openStart = openStack[s];
    let openEnd = openStart + 1;
    while (s + 1 < openStack.length && openStack[s + 1] === openEnd) {
      s++;
      openEnd++;
    }
    unmatchedOpenToken(openStart, openEnd);
  }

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
export function findPlaceholders(
  value: string,
  options?: { allowMergeTags?: boolean },
): string[] {
  return unfilledPlaceholders(value, { allowMergeTags: options?.allowMergeTags ?? false });
}

const blockTags = new Set<EmailTag>(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote']);

/** Checks parsed text nodes and image descriptions only, never raw HTML markup. */
export function unfilledPlaceholdersInNodes(
  nodes: EmailNode[],
  options?: { allowMergeTags?: boolean },
): string[] {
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
  return unfilledPlaceholders(chunks.join('\n'), options);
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
  if (input.attachments > 0 || (rules.first_email_plain_text && (input.inline_images > 0 || hasImgTag))) {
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
    hasAnchorTag || (rules.first_email_plain_text && hasImgTag) || schemeUrlPattern.test(bodyText) || wwwUrlPattern.test(bodyText);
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
