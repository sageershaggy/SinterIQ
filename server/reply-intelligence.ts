import { humanVoice } from './human-voice';
import { decodeHTMLStrict } from 'entities';
import { providerKit, screenDraftInput, type ProviderPrivacy } from './email-projection';
import { z } from 'zod';
import type { GenerationConfig, Generate } from './ai';
import { HttpError, requiredText, text } from './validation';
import { replyCategories, type ReplyCategory } from '../shared/mailbox';
import { recipientZone, offsetAt } from '../shared/send-later';
import { scheduleNextSend } from '../shared/schedule';
import {
  emptyVoiceKit,
  enforceVoiceKitOnEmail,
  type BrandVoiceKit,
  type VoiceKitFlags,
} from '../shared/brand-voice';

const dayMs = 86_400_000;
const hourMs = 3_600_000;

const oooSubjectPattern =
  /\b(out\s+of\s+(?:the\s+)?office|automatic\s+reply|auto[\s-]?reply|autoreply|abwesenheitsnotiz|absence\s+du\s+bureau|away\s+from\s+(?:the\s+)?office|on\s+annual\s+leave|vacation\s+reply)\b/i;

const oooBodyPattern =
  /\b(this\s+is\s+an\s+automatic\s+reply|auto[\s-]?generated\s+(?:reply|message|response)|i(?:'m|\s+am)\s+(?:currently\s+)?(?:out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|on\s+(?:annual\s+)?leave|on\s+vacation|on\s+holiday|traveling\s+with\s+limited)|i(?:'ll|\s+will)\s+be\s+(?:out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|on\s+(?:annual\s+)?leave|on\s+vacation|on\s+holiday)|currently\s+out\s+of\s+(?:the\s+)?office|out\s+of\s+(?:the\s+)?office\s+(?:until|through|from|today)|(?:will\s+)?have\s+limited\s+access\s+to\s+(?:my\s+)?email|abwesenheitsnotiz|bin\s+(?:derzeit\s+)?nicht\s+im\s+(?:büro|buero|haus))\b/i;

const htmlTagHintPattern = /<\/?(?:html|body|div|p|br|blockquote|table|tr|td|hr|span|a|style|script)\b/i;

const quoteHtmlContainerClassPattern =
  /\b(?:gmail_quote|gmail_extra|yahoo_quoted|moz-cite-prefix|OutlookMessageHeader|AppleOriginalContents|protonmail_quote|zmail_extra|elq-quote)\b/i;

const quoteHtmlContainerIdPattern = /\b(?:divRplyFwdMsg|appendonsend|OLK_SRC_BODY_SECTION)\b/i;

const forwardSubjectPrefixPattern = /^\s*(?:fwd?|wg|tr|rv)\s*:/i;
const replyOrForwardSubjectPrefixPattern = /^\s*(?:re|aw|sv|vs|antw|fwd?|wg|tr|rv)\s*:/i;

const quoteBlockCutoffPatterns: ReadonlyArray<RegExp> = [
  // Standard "On ... wrote:" (English) and localized equivalents
  /^\s*on\s+.{3,220}?\bwrote\s*:\s*$/i,
  /^\s*am\s+.{3,220}?\bschrieb\b.{0,120}:\s*$/i,
  /^\s*le\s+.{3,220}?\ba\s+[ée]crit\s*:\s*$/i,
  /^\s*el\s+.{3,220}?\bescribi[oó]\s*:\s*$/i,
  /^\s*il\s+(?:giorno\s+)?.{3,220}?\bha\s+scritto\s*:\s*$/i,
  /^\s*op\s+.{3,220}?\bschreef\b.{0,120}:\s*$/i,
  // Forwarded / original message dividers
  /^\s*-{2,}\s*(?:forwarded\s+message|original\s+message|urspr[uü]ngliche\s+nachricht|weitergeleitete\s+nachricht|message\s+d['’]origine|message\s+transf[ée]r[ée]|mensaje\s+original|mensaje\s+reenviado)\s*-{2,}\s*$/i,
  /^\s*begin\s+forwarded\s+message\s*:\s*$/i,
  /^\s*_{6,}\s*$/,
];

const emailHeaderLinePattern =
  /^\s*(?:from|sent|date|to|cc|subject|von|gesendet|datum|an|betreff|de|envoy[ée]|à|objet|para|asunto)\s*:\s*.+$/i;

const imtFooterLinePatterns: ReadonlyArray<RegExp> = [
  // IMT plain-text and HTML-flattened footers
  /^\s*unsubscribe\s*:\s*https?:\/\/\S+\s*$/i,
  /^\s*reply\s+with\s+["“'']?unsubscribe["”'']?\s+to\s+stop\s+further\s+emails\.?\s*$/i,
  /^.+<[^<>\s]+@[^<>\s]+>\s*[·•|–-]\s*unsubscribe\s*$/i,
  // Common mailing-list / outbound email footer boilerplate
  /^\s*(?:click\s+here\s+to\s+unsubscribe|to\s+unsubscribe(?:,\s*|\s+from\s+).*|if\s+you\s+(?:no\s+longer\s+)?wish\s+to\s+(?:receive|unsubscribe).*|manage\s+(?:your\s+)?email\s+preferences\b.*|you\s+are\s+receiving\s+this\s+email\s+because\b.*)$/i,
  /^\s*https?:\/\/\S+\/unsubscribe\/[a-f0-9]{16,}\S*\s*$/i,
];

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:[a-z][a-z0-9]{1,31}|#(?:x[\da-f]{1,8}|\d{1,8}));/gi, (entity) => {
    const decoded = decodeHTMLStrict(entity);
    const value = decoded === entity ? decodeHTMLStrict(entity.toLowerCase()) : decoded;
    if (value === '\u00a0') return ' ';
    if (value === '\u2018' || value === '\u2019') return "'";
    if (value === '\u201c' || value === '\u201d') return '"';
    return value;
  });
}

/**
 * Strips quoted HTML containers (`<blockquote>`, Gmail/Yahoo/Outlook quote divs, IMT footer `<p>`),
 * then converts the remaining HTML into plain text lines.
 */
function stripHtmlQuotedContent(html: string): string {
  let text = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    // Cut at Outlook's reply divider markers (<div id="appendonsend"> or <hr id="stopSpelling">)
    .replace(/<div\b[^>]*\bid\s*=\s*["']?appendonsend["']?[^>]*>[\s\S]*$/i, '')
    .replace(/<hr\b[^>]*\bid\s*=\s*["']?stopSpelling["']?[^>]*>[\s\S]*$/i, '')
    // Strip IMT's own HTML footer paragraph containing an unsubscribe link or prompt
    .replace(
      /<p\b[^>]*>(?:(?!<\/p>)[\s\S])*(?:\/unsubscribe\/[a-f0-9]{16,}|Reply\s+with\s+[“"']?unsubscribe[”"']?\s+to\s+stop\s+further\s+emails)[\s\S]*?<\/p>/gi,
      '\n',
    );

  // Remove balanced <blockquote>...</blockquote> and quoted <div>...</div> blocks cleanly.
  const tagRe = /<(\/?)(blockquote|div)\b([^>]*)>/gi;
  let out = '';
  let lastIndex = 0;
  let skipDepth = 0;
  let skipTag = '';
  for (const m of text.matchAll(tagRe)) {
    const idx = m.index ?? 0;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (skipDepth === 0) {
      if (!closing) {
        const isQuoteContainer =
          tag === 'blockquote' ||
          quoteHtmlContainerClassPattern.test(attrs) ||
          quoteHtmlContainerIdPattern.test(attrs);
        if (isQuoteContainer) {
          out += text.slice(lastIndex, idx) + '\n';
          skipDepth = 1;
          skipTag = tag;
          lastIndex = idx + m[0].length;
        }
      }
    } else if (tag === skipTag) {
      if (closing) {
        skipDepth--;
        if (skipDepth === 0) {
          lastIndex = idx + m[0].length;
          skipTag = '';
        }
      } else {
        skipDepth++;
      }
    }
  }
  if (skipDepth === 0) {
    out += text.slice(lastIndex);
  }
  text = out;

  // Convert block boundaries and line breaks to newlines, then remove remaining tags.
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote)>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(text);
}

/**
 * Extracts only the newly written part of an email reply, stripping HTML quotes, `>` quoted lines,
 * "On ... wrote:" / forwarded message blocks, Outlook header blocks, and IMT's own email footers.
 */
export function extractNewReplyText(body: string): string {
  if (!body) return '';
  let normalized = body.replace(/\r\n?/g, '\n');
  if (htmlTagHintPattern.test(normalized)) {
    normalized = stripHtmlQuotedContent(normalized);
  }

  const rawLines = normalized.split('\n');
  const kept: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // Check single-line quote/forward cutoffs
    if (quoteBlockCutoffPatterns.some((re) => re.test(trimmed))) {
      break;
    }

    // Check two-line "On ... \n ... wrote:" attribution header
    if (i + 1 < rawLines.length) {
      const joinedTwo = trimmed + ' ' + rawLines[i + 1].trim();
      if (
        /^(?:on|am|le|el|il|op)\s+/i.test(trimmed) &&
        quoteBlockCutoffPatterns.some((re) => re.test(joinedTwo))
      ) {
        break;
      }
    }

    // Check Outlook-style quoted/forwarded header block (2+ consecutive email headers)
    if (emailHeaderLinePattern.test(trimmed)) {
      let headerCount = 1;
      for (let j = i + 1; j < Math.min(rawLines.length, i + 6); j++) {
        const nextTrimmed = rawLines[j].trim();
        if (!nextTrimmed) continue;
        if (emailHeaderLinePattern.test(nextTrimmed)) headerCount++;
        else break;
      }
      if (headerCount >= 2) break;
    }

    // Drop quoted lines (`>` or `|` prefix)
    if (/^\s*[>|]/.test(line)) continue;

    // Drop IMT's own footers and standard unsubscribe footer lines
    if (imtFooterLinePatterns.some((re) => re.test(trimmed))) continue;

    // Drop a sender-line immediately preceding an IMT footer (e.g. "Research Team <r@x.com>" followed by "Unsubscribe: ...")
    if (
      /^.+<[^<>\s]+@[^<>\s]+>\s*$/.test(trimmed) &&
      i + 1 < rawLines.length &&
      imtFooterLinePatterns.some((re) => re.test(rawLines[i + 1].trim()))
    ) {
      continue;
    }

    kept.push(trimmed);
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const negationBeforeOptOutPattern =
  /\b(?:(?:don['’]?t|do\s+not|didn['’]?t|did\s+not|no\s+need\s+to|not\s+(?:asking|trying|looking|wanting|meaning)\s+to|never\s+(?:asked|meant)\s+to|don['’]?t\s+want\s+to|do\s+not\s+want\s+to)\s+(?:please\s+)?(?:to\s+)?(?:unsubscribe|opt[\s-]*(?:me\s+|us\s+)?out|remove|take\s+(?:me|us|my\s+(?:email|address))\s+off|stop\s+(?:emailing|contacting|sending))|please\s+keep\s+(?:me|us)\s+on|keep\s+(?:me|us)\s+subscribed|nicht\s+(?:abmelden|austragen|entfernen)|ne\s+(?:me\s+)?(?:d[ée]sinscri|d[ée]sabonn)\w*\s+pas|ne\s+pas\s+(?:me\s+)?(?:d[ée]sinscrire|d[ée]sabonner)|no\s+(?:quiero\s+|hace\s+falta\s+)?(?:darme\s+de\s+baja|cancelar|quitarme))\b/i;

const technicalUnsubscribeMentionPattern =
  /\bunsubscribe\s+(?:link|button|url|page|footer|rate|option|feature|header|text)\b/i;

const explicitImperativeOptOutPattern =
  /\b(?:please\s+unsubscribe|unsubscribe\s+(?:me|us)|(?:please\s+)?(?:remove|take)\s+(?:me|us)\s+(?:from|off)|(?:please\s+)?stop\s+(?:emailing|contacting|messaging)|(?:do\s+not|don['’]?t|never)\s+(?:email|contact|message)\s+(?:me|us)|opt\s+(?:me|us)\s+out)\b/i;

const hedgedOrQuestionPattern =
  /(?:\?\s*$|\b(?:should\s+i|can\s+i|could\s+i|would\s+i|maybe|perhaps|might|wondering\s+(?:if|whether)|not\s+sure\s+(?:if|whether))\b)/i;

/** Clear, explicit opt-out commands across English, German, French and Spanish. */
const clearOptOutPatterns: ReadonlyArray<RegExp> = [
  // Standalone short commands
  /^\s*(?:please\s+)?(?:unsubscribe(?:\s+(?:me|us))?|opt[\s-]?out|remove\s+(?:me|us)|stop|abmelden|bitte\s+abmelden|d[ée]sinscrire|d[ée]sabonner|darme\s+de\s+baja|baja)[\s.!]*$/i,
  // English explicit requests
  /\b(?:please\s+)?unsubscribe(?:\s+(?:me|us|my\s+(?:email|address)|this\s+(?:email|address)))?(?:\s+from\s+(?:this|your|the|all|future)\s+(?:mailing\s+)?(?:list|emails?|messages?|campaigns?|updates?|sequence))?\b/i,
  /\b(?:please\s+)?remove\s+(?:me|us|my\s+(?:email|address)|this\s+(?:email|address))(?:\s+(?:from|off)(?:\s+(?:your|the|this|all))?(?:\s+(?:mailing\s+)?(?:list|emails?|database|contacts?|outreach|distribution|sequence))?)?\b/i,
  /\b(?:please\s+)?take\s+(?:me|us|my\s+(?:email|address)|this\s+(?:email|address))\s+off(?:\s+(?:your|the|this|all))?(?:\s+(?:mailing\s+)?(?:list|emails?|database|contacts?|outreach|distribution|sequence))?\b/i,
  /\b(?:please\s+)?stop\s+(?:emailing|contacting|messaging|writing(?:\s+to)?\s+(?:me|us)|sending\s+(?:me|us)(?:\s+(?:emails?|messages?))?|sending\s+(?:these\s+|those\s+|further\s+|more\s+)?(?:emails?|messages?))\b/i,
  /\b(?:please\s+)?(?:do\s+not|don['’]?t|never)\s+(?:email|contact|message|write\s+to)\s+(?:me|us)(?:\s+again)?\b/i,
  /\b(?:please\s+)?opt\s+(?:me|us)\s+out\b/i,
  /\b(?:i\s+(?:would\s+like|want|wish)\s+to|please)\s+be\s+removed(?:\s+from\s+(?:your|the|this|all)\s+(?:mailing\s+)?(?:list|emails?|database))?\b/i,
  /\bno\s+(?:more|further)\s+emails(?:\s+please)?\b/i,
  // German explicit requests
  /\b(?:bitte\s+)?(?:mich|uns)?\s*(?:abmelden|austragen)\b/i,
  /\b(?:bitte\s+)?(?:mich|uns|meine\s+(?:e-?mail(?:-?adresse)?|adresse))\s+von\s+(?:ihrer|der)\s+(?:liste|verteilerliste)\s+(?:entfernen|streichen|nehmen)\b/i,
  /\bkeine\s+weiteren\s+(?:e-?mails|nachrichten)\b/i,
  /\b(?:bitte\s+)?kontaktieren\s+sie\s+(?:mich|uns)\s+nicht\s+mehr\b/i,
  // French explicit requests
  /\b(?:veuillez|merci\s+de)\s+(?:me|nous)\s+(?:d[ée]sinscrire|d[ée]sabonner|retirer\s+de\s+(?:votre|la)\s+liste)\b/i,
  /\b(?:je\s+(?:souhaite|veux)\s+me\s+)?(?:d[ée]sinscrire|d[ée]sabonner)\b/i,
  /\bne\s+(?:plus\s+(?:me|nous)\s+contacter|(?:me|nous)\s+contactez\s+plus|m['’]envoyez\s+plus\s+d['’]e-?mails)\b/i,
  // Spanish explicit requests
  /\b(?:por\s+favor[,\s]+)?(?:darme\s+de\s+baja|d[ée]nme\s+de\s+baja|cancela(?:r)?\s+(?:mi\s+)?suscripci[oó]n|qu[ií]tame\s+de\s+(?:tu|su|la)\s+lista)\b/i,
  /\bno\s+(?:me|nos)\s+(?:escriban?|env[ií]en|contacten)\s+m[aá]s\b/i,
];

const possibleOptOutKeywordPattern =
  /\b(?:unsubscribe|opt[\s-]?out|remove\s+(?:me|us)|take\s+(?:me|us)\s+off|stop\s+emailing|abmelden|austragen|d[ée]sinscrire|d[ée]sabonner|darme\s+de\s+baja)\b/i;

function splitClauses(text: string): string[] {
  return text
    .split(/(?:\n+|(?<=[.!?])\s+)/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Evaluates only newly written text for an explicit opt-out request.
 * Returns:
 * - `'clear'`: unambiguous opt-out request (safe to act automatically)
 * - `'unclear'`: ambiguous mention (keep as Inbox suggestion, do not auto-block)
 * - `'none'`: no opt-out intent (including negated statements or technical mentions)
 */
export function classifyUnsubscribeIntent(
  newBody: string,
  subject: string,
): 'clear' | 'unclear' | 'none' {
  const candidates = splitClauses(newBody);
  const cleanSubject = (subject || '').trim();
  // Never inspect a Re:/Fwd: subject line, because it quotes the earlier thread subject.
  if (cleanSubject && !replyOrForwardSubjectPrefixPattern.test(cleanSubject)) {
    candidates.push(cleanSubject);
  }

  let sawUnclear = false;

  for (const clause of candidates) {
    if (!possibleOptOutKeywordPattern.test(clause) && !clearOptOutPatterns.some((re) => re.test(clause))) {
      continue;
    }
    if (negationBeforeOptOutPattern.test(clause)) {
      continue;
    }
    if (
      technicalUnsubscribeMentionPattern.test(clause) &&
      !explicitImperativeOptOutPattern.test(clause)
    ) {
      continue;
    }
    if (hedgedOrQuestionPattern.test(clause)) {
      sawUnclear = true;
      continue;
    }
    if (clearOptOutPatterns.some((re) => re.test(clause))) {
      return 'clear';
    }
    sawUnclear = true;
  }

  return sawUnclear ? 'unclear' : 'none';
}

const monthMap: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function validUtcDay(year: number, monthIndex: number, day: number): number | null {
  if (year < 2000 || year > 2100 || monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31)
    return null;
  const ms = Date.UTC(year, monthIndex, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== monthIndex || d.getUTCDate() !== day)
    return null;
  return ms;
}

function addBusinessDays(baseDayMs: number, count: number): number {
  let current = baseDayMs;
  let added = 0;
  while (added < count) {
    current += dayMs;
    const dow = new Date(current).getUTCDay();
    if (dow !== 0 && dow !== 6) added++;
  }
  return current;
}

function inferYear(monthIndex: number, day: number, ref: Date): number {
  const refYear = ref.getUTCFullYear();
  const refDay = Date.UTC(refYear, ref.getUTCMonth(), ref.getUTCDate());
  const thisYear = validUtcDay(refYear, monthIndex, day);
  if (thisYear !== null && thisYear >= refDay) return refYear;
  return refYear + 1;
}

function extractReturnDate(source: string, receivedAt: string): string {
  const parsedRef = Date.parse(receivedAt);
  const ref = new Date(Number.isFinite(parsedRef) ? parsedRef : Date.now());
  const baseDayMs = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const minDayMs = baseDayMs + dayMs;
  const maxDayMs = baseDayMs + 30 * dayMs;

  const candidates: Array<{ ms: number; priority: number; index: number }> = [];
  const cuePrefix = /\b(?:back|return(?:ing)?|until|through|till|to|bis(?:\s+zum)?)\s+(?:on\s+)?$/i;
  const record = (ms: number | null, index: number) => {
    if (ms === null) return;
    const before = source.slice(Math.max(0, index - 30), index);
    const priority = cuePrefix.test(before) ? 2 : 1;
    candidates.push({ ms, priority, index });
  };

  // ISO dates: YYYY-MM-DD
  for (const m of source.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    record(validUtcDay(Number(m[1]), Number(m[2]) - 1, Number(m[3])), m.index ?? 0);
  }
  // Month Day[, Year]: "Dec 15", "December 15, 2026"
  for (const m of source.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:[,\s]+(\d{4}))?\b/gi,
  )) {
    const mon = monthMap[m[1].toLowerCase()];
    const dayNum = Number(m[2]);
    const year = m[3] ? Number(m[3]) : inferYear(mon, dayNum, ref);
    record(validUtcDay(year, mon, dayNum), m.index ?? 0);
  }
  // Day Month [Year]: "18 Dec 2026", "18 December"
  for (const m of source.matchAll(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:[,\s]+(\d{4}))?\b/gi,
  )) {
    const dayNum = Number(m[1]);
    const mon = monthMap[m[2].toLowerCase()];
    const year = m[3] ? Number(m[3]) : inferYear(mon, dayNum, ref);
    record(validUtcDay(year, mon, dayNum), m.index ?? 0);
  }
  // Numeric dates: MM/DD/YYYY or DD.MM.YYYY
  for (const m of source.matchAll(/\b(\d{1,2})([/.])(\d{1,2})\2(\d{4})\b/g)) {
    const a = Number(m[1]);
    const sep = m[2];
    const b = Number(m[3]);
    const year = Number(m[4]);
    let mon: number;
    let dayNum: number;
    if (sep === '.') {
      dayNum = a;
      mon = b - 1;
    } else if (a > 12) {
      dayNum = a;
      mon = b - 1;
    } else {
      mon = a - 1;
      dayNum = b;
    }
    record(validUtcDay(year, mon, dayNum), m.index ?? 0);
  }

  const future = candidates.filter((c) => c.ms >= minDayMs);
  if (future.length) {
    // Prefer explicitly return-cued dates, then the latest date in text (handles "from X until Y").
    future.sort((a, b) => b.priority - a.priority || b.index - a.index);
    const chosen = Math.min(maxDayMs, Math.max(minDayMs, future[0].ms));
    return formatUtcDay(chosen);
  }
  return formatUtcDay(addBusinessDays(baseDayMs, 4));
}

export interface ReplyHeuristicResult {
  category: 'OUT_OF_OFFICE' | 'UNSUBSCRIBE' | '';
  summary: string;
  ooo_return_date: string | null;
  /** True only for a clear, explicit opt-out request in the newly written reply text. */
  auto_suppress: boolean;
}

/**
 * Deterministic detection for Out-of-Office auto-replies and explicit unsubscribe requests.
 * Past-tense human replies ("I was out last week") deliberately do NOT trigger OUT_OF_OFFICE.
 * Unsubscribe detection inspects ONLY the newly written part of the reply (stripping quoted lines,
 * "On ... wrote:" / forwarded blocks, HTML quotes, and IMT footers) and respects negations.
 */
export function detectReplyHeuristic(
  subject: string,
  body: string,
  receivedAt: string,
): ReplyHeuristicResult {
  const cleanSubject = (subject || '').trim();
  const newBody = extractNewReplyText(body || '');
  const oooCombined = cleanSubject + '\n' + newBody;

  if (
    !forwardSubjectPrefixPattern.test(cleanSubject) &&
    (oooSubjectPattern.test(cleanSubject) || oooBodyPattern.test(newBody))
  ) {
    const returnDate = extractReturnDate(oooCombined, receivedAt);
    return {
      category: 'OUT_OF_OFFICE',
      summary: 'Out-of-office auto-reply detected; expected return ' + returnDate + '.',
      ooo_return_date: returnDate,
      auto_suppress: false,
    };
  }

  const intent = classifyUnsubscribeIntent(newBody, cleanSubject);
  if (intent === 'clear') {
    return {
      category: 'UNSUBSCRIBE',
      summary: 'Recipient requested to be removed from future emails.',
      ooo_return_date: null,
      auto_suppress: true,
    };
  }
  if (intent === 'unclear') {
    return {
      category: 'UNSUBSCRIBE',
      summary: 'Possible unsubscribe mention — review in Inbox before blocking.',
      ooo_return_date: null,
      auto_suppress: false,
    };
  }
  return { category: '', summary: '', ooo_return_date: null, auto_suppress: false };
}

/** Computes a business-day 09:00 timestamp for snoozing a sequence to an OOO return date. */
export function snoozeTargetForDate(
  returnDate: string,
  receivedAt: string,
  country = '',
): number {
  const receivedMs = Date.parse(receivedAt);
  const floorMs = Number.isFinite(receivedMs) ? receivedMs : Date.now();
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(returnDate);
  if (!parts) {
    return scheduleNextSend(floorMs, 4, '09:00', { skipWeekends: true, country });
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]) - 1;
  const dayNum = Number(parts[3]);
  const zone = recipientZone(country);
  const offsetHours = zone === 'UTC' ? null : offsetAt(Date.UTC(year, month, dayNum), zone);
  const dayStartMs =
    offsetHours !== null
      ? Date.UTC(year, month, dayNum, 0, 0, 0) - offsetHours * hourMs
      : new Date(year, month, dayNum, 0, 0, 0, 0).getTime();
  const scheduled = scheduleNextSend(dayStartMs, 0, '09:00', { skipWeekends: true, country });
  return Math.max(scheduled, floorMs);
}

const classifySchema = z.object({
  category: z.enum(replyCategories),
  summary: requiredText(300),
  ooo_return_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

const classifyPrompt = [
  'You classify inbound B2B sales email replies into exactly one category:',
  'INTERESTED, QUESTION, REFERRAL, NOT_NOW, NOT_INTERESTED, OUT_OF_OFFICE, or UNSUBSCRIBE.',
  'Return strict JSON: {"category": string, "summary": string, "ooo_return_date": string | null}.',
  'Rules: "summary" is one concise sentence describing what the sender asked or communicated.',
  'Set "ooo_return_date" to YYYY-MM-DD only when category is OUT_OF_OFFICE and a return date is stated, otherwise null.',
  'Do not classify a human reply mentioning past absence (e.g. "I was out last week") as OUT_OF_OFFICE.',
].join(' ');

function validIsoDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return validUtcDay(Number(match[1]), Number(match[2]) - 1, Number(match[3])) !== null
    ? value
    : null;
}

const signOff = /^(?:best(?: wishes| regards)?|kind regards|warm regards|regards|sincerely|thanks(?: again)?|thank you|cheers|yours sincerely|mit freundlichen gr\u00fc(?:ss|\u00df)en|viele gr\u00fc(?:ss|\u00df)e|(?:bien )?cordialement|saludos|atentamente|saluti)(?=$|[\s,!.:-])/iu;
const mobileFooter = /^(?:sent from (?:my |mail for )|get outlook for |von meinem .+ gesendet|envoy\u00e9 de mon |enviado desde mi )/iu;

// A short answer can look like a name, a street address or even a phone number.
const shortAnswer = /^(?:yes|no|yep|nope|ok(?:ay)?|sure|maybe|absolutely|confirmed|sounds good|(?:not )?(?:interested|available)|today|tomorrow|next week)\b/i;
const weekdayAnswer = /^(?:(?:next|this|on|either) )?(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/i;
function isReplyAnswer(line: string) {
  if (/@|https?:|www\./i.test(line)) return false;
  if (shortAnswer.test(line) || weekdayAnswer.test(line)) return true;
  if (/^\d{1,4}[-./]\d{1,2}[-./]\d{1,4}$/.test(line)) return true;
  const month = /^(?:([a-z]+)\.?\s+\d{1,2}|\d{1,2}\s+([a-z]+))\b/i.exec(line);
  return !!month && Object.hasOwn(monthMap, (month[1] || month[2]).toLowerCase());
}

export function replyBodyForAi(body: string) {
  const lines = extractNewReplyText(body).split('\n');
  // Footer boilerplate often contains imperatives such as "please notify".
  const disclaimer = /^(?:please (?:consider (?:the )?environment|think before (?:you )?print(?:ing)?)|confidentiality (?:notice|disclaimer)|this (?:e-?mail|message) (?:and .{0,80} )?(?:is confidential|may contain confidential|is intended (?:only |solely )?for)|if you (?:are not the intended recipient|have received this .{0,30}in error))\b/i;
  const footer = lines.findIndex((line, i) => i > 0 && disclaimer.test(line));
  if (footer >= 0) lines.splice(footer);
  const looksLikeName = (s: string) =>
    /^\p{Lu}[\p{L}\p{M}.'’-]*(?: +\p{Lu}[\p{L}\p{M}.'’-]*){0,4}$/u.test(s);
  const contact = /@|https?:|www\.|\d{3}|^--/i;
  const title = /\b(?:director|manager|president|founder|owner|head of|officer|CEO|CTO|COO|VP|engineer)\b/i;
  const request = /^(?:please|can|could|will you|would|when|where|what|how|we|i|send|let['’]s|do you)\b|\bplease\b|\?/i;
  const end = lines.findIndex((line, index) => {
    if (/^--+$/.test(line) || mobileFooter.test(line)) return true;
    const closing = signOff.exec(line);
    if (!closing && (!index || !looksLikeName(line) || lines.length - index > 12)) return false;
    const tail = lines.slice(index + 1).filter(Boolean);
    // Without a sign-off, require a name followed by a title and contact block.
    if (!closing) {
      return title.test(tail[0] ?? '') && tail.some((s) => contact.test(s) || /^\d+\s/.test(s)) &&
        !tail.some((s) => request.test(s) && !contact.test(s));
    }
    const suffix = line.slice(closing[0].length).replace(/^[\s,!.:-]+/, '');
    if (suffix && (!looksLikeName(suffix) || request.test(suffix))) return false;
    // A conversational "Thanks" can precede an answer with no request words.
    // A number in the middle of a sentence alone is not a phone or address.
    if (/^thank/i.test(closing[0])) {
      if (tail.length > 12 || isReplyAnswer(suffix) || tail.some(isReplyAnswer)) return false;
      // Keep @ and domain separators out of the repeated fields. A failed match must
      // never search through combinations of possible email or phone delimiters.
      const contactLine =
        /^(?:(?:phone|tel(?:ephone|efon)?|mobile|mob|cell|direct|office|fax|e-?mail|mail|web(?:site)?|url|linkedin|[mtpfewd])\s*[:.]\s*)?(?:[^\s@]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,127}[\p{L}\p{N}-]{1,63}|https?:\/\/\S+|www\.\S+|(?=(?:\D*\d){5})[+\d()./\u00b7\p{Pd} ]{5,})$/iu;
      const usAddress = /^\d+[a-z]?(?:-\d+[a-z]?)?\s+\p{Lu}[\p{L}\p{M}\d .,'’/-]{1,65}$/u;
      const euStreet =
        /^\p{Lu}[\p{L}\p{M}.'’-]*(?: (?:\p{Lu}[\p{L}\p{M}.'’-]*|de|la|del|della|der|du|des|da|di|le|les|van|von|am|an|im|zu|zur|zum)){0,4} \d{1,5}[a-z]?(?:[-/]\d{1,5}[a-z]?)?$/u;
      const postalCity =
        /^(?:[A-Z]{1,2}-)?\d{4,6}(?:-\d{3,4})? \p{Lu}[\p{L}\p{M}.'’-]*(?:,? \p{Lu}[\p{L}\p{M}.'’-]*){0,4}$/u;
      const cityRegion =
        /^\p{Lu}[\p{L}\p{M}.'’-]*(?: \p{Lu}[\p{L}\p{M}.'’-]*){0,3},\s*(?:[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z][A-Z\d]|\p{Lu}[\p{L}\p{M}.'’-]*(?: \p{Lu}[\p{L}\p{M}.'’-]*){0,3}(?: (?:\d{4,6}(?:-\d{3,4})?|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z][A-Z\d]))?)$/u;
      const properWord = "\\p{Lu}[\\p{L}\\p{M}.'’-]*(?:/\\p{Lu}[\\p{L}\\p{M}.'’-]*)*,?";
      const entityOrTitle = new RegExp(
        `^${properWord}(?: (?:[&/\\p{Pd}]|of|and|for|und|de|la|van|von|${properWord})){0,7}$`,
        'u',
      );
      const singleWordSentence = /^\p{Lu}[\p{L}\p{M}'’-]+\.$/u;
      const signaturePart = (s: string) =>
        /^--+$/.test(s) ||
        mobileFooter.test(s) ||
        contactLine.test(s) ||
        usAddress.test(s) ||
        euStreet.test(s) ||
        postalCity.test(s) ||
        cityRegion.test(s) ||
        (!singleWordSentence.test(s) && (looksLikeName(s) || entityOrTitle.test(s)));
      const parts = tail.flatMap((s) => s.split(/[|·•]/).map((part) => part.trim()));
      if (!parts.every(signaturePart)) return false;
      // A lone title-cased phrase or address pattern is weak evidence on its own.
      if (!suffix && parts.length === 1) {
        const [part] = parts;
        const name = looksLikeName(part) && (index > 0 || part.includes(' '));
        if (!name && !contactLine.test(part)) return false;
      }
    }
    return !tail.some((s) => !mobileFooter.test(s) && !contact.test(s) && request.test(s));
  });
  return (end < 0 ? lines : lines.slice(0, end)).join('\n').trimEnd();
}

export async function classifyReplyWithAi(
  deps: { generate: Generate; aiConfig: GenerationConfig },
  input: {
    subject: string;
    body: string;
    received_at: string;
    company: string;
    project_name: string;
    privacy?: ProviderPrivacy;
  },
): Promise<{ category: ReplyCategory; summary: string; ooo_return_date: string | null }> {
  const screened = screenDraftInput(
    {
      subject: input.subject,
      body: replyBodyForAi(input.body),
      received_at: input.received_at,
      company: input.company,
      project_name: input.project_name,
    },
    input.privacy,
  );
  screened.subject = screened.subject.slice(0, 300);
  screened.body = screened.body.slice(0, 4000);
  const raw = await deps.generate(deps.aiConfig, classifyPrompt, screened, { op: 'reply' });
  const parsed = classifySchema.safeParse(raw);
  if (!parsed.success)
    throw new HttpError(502, 'The AI returned an unusable reply classification.');
  return {
    category: parsed.data.category,
    summary: parsed.data.summary,
    ooo_return_date:
      parsed.data.category === 'OUT_OF_OFFICE' ? validIsoDay(parsed.data.ooo_return_date) : null,
  };
}

const suggestSchema = z.object({
  reply: requiredText(4000),
  notes: text(600).default(''),
});

const suggestPrompt = [
  'You draft concise, natural plain-text replies to inbound B2B email responses for a human salesperson to review before sending.',
  'Return strict JSON: {"reply": string, "notes": string}.',
  'Rules: answer the sender directly, stay grounded in the supplied project, qualification, and booking_link fields.',
  'If brand_voice_kit is supplied, follow its tone_rules, only cite proof from its proof_points, never use any phrase in banned_phrases, and only use numbers present in the kit or verified company facts.',
  'If the sender is interested or asking to meet and booking_link is non-empty, include booking_link cleanly.',
  'Never invent prices, timelines, case studies, or commitments not in the context.',
  humanVoice,
  'Do not include a signature or unsubscribe footer; those are added automatically when sent.',
  'Keep it plain text (no HTML), concise (under 130 words), and helpful. "notes" is one sentence on the approach.',
].join(' ');

export async function suggestReplyWithAi(
  deps: { generate: Generate; aiConfig: GenerationConfig },
  input: {
    inbound_subject: string;
    inbound_body: string;
    reply_category: string;
    project: { name: string; description: string; summary: string };
    company: { name: string; industry: string; country: string; city: string; website: string };
    contact_role: string;
    why_qualified: string;
    best_service: string;
    booking_link: string;
    privacy?: ProviderPrivacy;
    brand_voice_kit?: BrandVoiceKit;
    verified_facts?: readonly string[];
  },
): Promise<{ reply: string; notes: string; voice_flags: VoiceKitFlags }> {
  const kit = input.brand_voice_kit ?? emptyVoiceKit();
  const screened = screenDraftInput(
    {
      inbound_subject: input.inbound_subject,
      inbound_body: replyBodyForAi(input.inbound_body),
      reply_category: input.reply_category,
      project: { name: input.project.name, summary: input.project.summary },
      company: input.company,
      why_qualified: input.why_qualified,
      best_service: input.best_service,
      booking_link: input.booking_link,
      brand_voice_kit: providerKit(kit),
    },
    input.privacy,
  );
  screened.inbound_subject = screened.inbound_subject.slice(0, 300);
  screened.inbound_body = screened.inbound_body.slice(0, 4000);
  const raw = await deps.generate(deps.aiConfig, suggestPrompt, screened, { op: 'reply' });
  const parsed = suggestSchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(502, 'The AI returned an unusable reply draft.');
  const enforced = enforceVoiceKitOnEmail({
    text: parsed.data.reply,
    kit,
    verifiedFacts: input.verified_facts ?? [
      input.company.name,
      input.company.industry,
      input.company.country,
      input.company.city,
      input.why_qualified,
      input.best_service,
    ],
  });
  return {
    reply: enforced.text,
    notes: parsed.data.notes,
    voice_flags: enforced.flags,
  };
}
