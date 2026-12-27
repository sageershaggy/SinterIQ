import { Parser } from 'htmlparser2';

// Never shown as words, whatever the styles say.
const silent = new Set([
  'script', 'style', 'noscript', 'svg', 'template', 'iframe', 'object', 'canvas', 'audio', 'video',
  'noembed', 'noframes', 'datalist',
]);
// Formatting inside a word or a number. Every other tag separates words.
const joins = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'font', 'mark', 'small', 'wbr', 'abbr',
]);
// Not visibility:hidden or opacity:0. Pages use those to fade ordinary text in while scrolling.
const offPage =
  /(?:^|;)\s*(?:display\s*:\s*none|(?:left|right|top|text-indent)\s*:\s*-\d{3,}(?:\.\d+)?(?:px|em|rem)?)\s*(?:!\s*important\s*)?(?=;|$)/i;

/** Parts of a page that are not the company speaking to a visitor. The one list for every reader. */
export const isHiddenPart = (name: string, attributes: Record<string, string>) =>
  silent.has(name) ||
  (attributes.hidden !== undefined && attributes.hidden !== 'until-found') ||
  (name === 'dialog' && attributes.open === undefined) ||
  offPage.test(attributes.style ?? '');

function collect(html: string, keepHidden: boolean, proof = false) {
  let text = '';
  let skipped = 0;
  const stack: boolean[] = [];
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        const skip = keepHidden ? silent.has(name) : isHiddenPart(name, attributes) ||
          (proof && ('hidden' in attributes ||
            /(?:^|;)\s*(?:visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0*)?)\s*(?:!\s*important\s*)?(?=;|$)/i.test(attributes.style ?? '')));
        stack.push(skip);
        if (skip) skipped++;
        if (!joins.has(name)) text += ' ';
      },
      onclosetag(name) {
        if (stack.pop()) skipped--;
        if (!joins.has(name)) text += ' ';
      },
      ontext(data) {
        if (!skipped) text += data;
      },
    },
    { decodeEntities: true },
  );
  // The parser slows down with every open tag. No real page nests this deep, so stop reading there.
  for (let at = 0; at < html.length && stack.length < 3000; at += 32_768)
    parser.write(html.slice(at, at + 32_768));
  parser.end();
  return text.replace(/[\u00ad\u200b\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

/** Evidence must be visible without a script. Never use the reading fallback below. */
export const evidenceText = (html: string) => collect(html, false, true);

/**
 * The words a visitor can read on this page. Comments, templates, scripts and hidden parts
 * are not the company speaking. A page that hides itself until its script runs is read whole.
 */
export function visibleText(html: string): string {
  const text = collect(html, false);
  if (text.length >= 200) return text;
  const whole = collect(html, true);
  return whole.length > text.length * 4 ? whole : text;
}
