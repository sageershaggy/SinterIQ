import { Parser } from 'htmlparser2';
import { extensionLabel, linkHidesHours, phoneCue } from './flow-numbers';
import { limiting } from './flow-restrictions';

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

// Unlike a reading, proof cannot assume that a script will reveal the text.
const zero = /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?(?:[a-z]+|%)?$/i;
// A zero X or Y factor collapses the text, even inside a larger transform.
const collapsedScale = (value: string) =>
  value.trim().split(/[,\s]+/, 2).some(axis => zero.test(axis));
function transparent(value: string) {
  if (/^(?:transparent|#[\da-f]{3}0|#[\da-f]{6}00)$/.test(value)) return true;
  const args = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]*)\)$/.exec(value)?.[1];
  if (!args) return false;
  const alpha = args.includes('/') ? args.split('/')[1] : args.split(',')[3];
  return !!alpha && zero.test(alpha.trim());
}
// Inline clipping applies to the entire subtree. For proof, accept only basic
// shapes whose dimensions we can read without resolving variables or SVG paths.
function emptyClip(value: string) {
  if (/^(?:none|auto|initial|unset|(?:border|padding|content)-box)$/.test(value)) return false;
  if (value.length > 4096) return true;
  const shape = /\b(circle|ellipse|inset|rect|xywh|polygon)\(([^()]*)\)/.exec(value);
  if (!shape) return true;
  const [, kind, body] = shape;
  const args = body.split(/\b(?:at|round)\b/)[0].trim().split(/[,\s]+/);
  if (kind === 'circle' || kind === 'ellipse') {
    if (args.some(v => zero.test(v))) return true;
    // The default radius is closest-side, which is zero at the box edge.
    const position = body.split(/\bat\b/)[1]?.trim();
    return args.every(v => !v || v === 'closest-side') && !!position &&
      position.split(/\s+/).some(v => zero.test(v) || /^(?:100%|top|right|bottom|left)$/.test(v));
  }
  if (kind === 'xywh') return args.slice(2).some(v => zero.test(v));
  if (kind === 'polygon') {
    // Collinear vertices enclose no area, even along a diagonal. Zero
    // coordinates have the same value with and without a unit.
    const coords = args.filter(v => v !== 'evenodd' && v !== 'nonzero');
    if (coords.length < 6 || coords.length % 2) return true;
    const units = ['', ''];
    const points = coords.map((v, i) => {
      const n = parseFloat(v);
      const unit = v.match(/[a-z%]+$/)?.[0] ?? '';
      if (n && units[i % 2] && units[i % 2] !== unit) return NaN;
      if (n) units[i % 2] = unit;
      return n;
    });
    if (!points.every(Number.isFinite)) return true;
    let area = 0;
    for (let i = 0; i < points.length; i += 2) {
      const next = (i + 2) % points.length;
      area += points[i] * points[next + 1] - points[next] * points[i + 1];
    }
    return area === 0;
  }
  const [top, right = top, bottom = top, left = right] = args;
  const collapsed = (start: string, end: string) => {
    if (kind === 'inset') {
      const percent = (v: string) => v.endsWith('%') ? parseFloat(v) : 0;
      return percent(start) + percent(end) >= 100;
    }
    if (start === 'auto') start = '0';
    if (end === 'auto') end = '100%';
    return (zero.test(start) || zero.test(end) || start.match(/[a-z%]+$/)?.[0] === end.match(/[a-z%]+$/)?.[0])
      && parseFloat(start) >= parseFloat(end);
  };
  return collapsed(top, bottom) || collapsed(left, right);
}

function hidesText(style: string) {
  let collapsed = false;
  let clipped = false;
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim().toLowerCase();
    if (property === 'visibility' && /^(hidden|collapse)$/.test(value)) return true;
    if (property === 'content-visibility' && value === 'hidden') return true;
    if ((property === 'opacity' || property === 'font-size') && zero.test(value)) return true;
    if (property === 'font' && value.split('/')[0].split(/\s+/).some(v => zero.test(v))) return true;
    if (/^(?:max-)?(?:height|width|inline-size|block-size)$/.test(property) && zero.test(value)) collapsed = true;
    if (/^overflow(?:-[xy])?$/.test(property) && /^(hidden|clip)(?:\s+(hidden|clip))?$/.test(value)) clipped = true;
    if (/^(?:clip|(?:-webkit-)?clip-path)$/.test(property) && emptyClip(value)) return true;
    if ((property === 'color' || property === '-webkit-text-fill-color') && transparent(value))
      return true;
    if (property === 'scale' && collapsedScale(value)) return true;
    if (property === 'filter' || property === 'transform' || property === '-webkit-transform') {
      for (const match of value.matchAll(/(?:opacity|scale(?:[xy]|3d)?)\(([^()]*)\)/g))
        if (collapsedScale(match[1])) return true;
    }
  }
  return collapsed && clipped;
}

export function hiddenFromProof(name: string, attrs: Record<string, string>) {
  if ('hidden' in attrs || /^(title|textarea|xmp)$/.test(name)) return true;
  if (!attrs.style) return isHiddenPart(name, attrs);
  const style = attrs.style.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
  return isHiddenPart(name, { ...attrs, style }) || hidesText(style);
}

const contactLabel = /(?<!\p{L})(?:e-?mail|mail|phone|call|whats[ -]?app|message|envelope|chat)(?!\p{L})/iu;
const contactIcon = /mail|phone|call|whats[ -]?app|message|envelope|chat/i;
const contactTarget = /^(?:(?:sms|whatsapp|skype|viber):|(?:(?:https?:)?\/\/)?(?:www\.)?(?:wa\.me|api\.whatsapp\.com|t\.me)(?=[:/?#]|$))/i;

// Remember the kind of link, including cues on child images and icons.
// Never put the destination or accessibility attributes in the reading.
export function contactLinks() {
  let start = -1;
  let depth = 0;
  let digits = '';
  let marker = '';
  return {
    open(name: string, attrs: Record<string, string>, offset: number, visible = true) {
      if (name === 'a' && depth) depth++;
      else if (name === 'a' && visible) {
        start = offset;
        depth = 1;
        const href = (attrs.href ?? '').trim().replace(/[\r\n\t]/g, '');
        marker = /^mailto:/i.test(href) ? '[mailto]' : /^tel:/i.test(href) ? '[tel]' :
          contactTarget.test(href) ? '[contact]' : '';
        digits = marker === '[tel]' ? href.replace(/\D/g, '') : '';
      }
      if (depth && !marker && (contactIcon.test(attrs.class ?? '') ||
        [attrs.label, attrs['aria-label'], attrs.title, attrs.alt].some(value => value && contactLabel.test(value))))
        marker = '[contact]';
    },
    close(name: string, text: string) {
      if (name !== 'a' || !depth || --depth) return text;
      const label = text.slice(start).replace(/\s+/g, ' ').trim();
      if (!marker && !contactLabel.test(label)) return text;
      if (marker !== '[tel]') {
        if (/@|\be-?mail\b/i.test(label) || phoneCue.test(label)) return text;
        return text + ' ' + (marker || '[contact]');
      }
      if (!/\p{N}/u.test(label)) return phoneCue.test(label) ? text : text + ' [tel]';
      const hours = label.replace(/\D/g, '') !== digits && linkHidesHours(label);
      const mask = limiting(label) || hours ? '[hidden phone]' : '[phone]';
      // Keep only the cue when the entire extension is the clickable label.
      const cue = extensionLabel.test(label) ? 'Ext. ' : '';
      return text.slice(0, start) + ' ' + cue + mask;
    },
  };
}

function collect(html: string, keepHidden: boolean, proof = false) {
  let text = '';
  const links = proof ? contactLinks() : undefined;
  let skipped = 0;
  // Keep proof blocks until Flow has screened contact cards. A cell break
  // after digits prevents a count noun in the next cell, but stays in the row.
  const gap = (name: string) => {
    if (!proof || skipped) return ' ';
    if (name === 'li' || name === 'tr') return '\n';
    if (name === 'td' || name === 'th') return '\v';
    return /^(?:div|h[1-6]|p|br)$/.test(name) ? '\t' : ' ';
  };
  const stack: boolean[] = [];
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        const skip = keepHidden ? silent.has(name) :
          proof ? hiddenFromProof(name, attributes) : isHiddenPart(name, attributes);
        links?.open(name, attributes, text.length, !skipped && !skip);
        stack.push(skip);
        if (skip) skipped++;
        if (!joins.has(name)) text += gap(name);
      },
      onclosetag(name) {
        if (links) text = links.close(name, text);
        if (!joins.has(name)) text += gap(name);
        if (stack.pop()) skipped--;
      },
      ontext(data) {
        if (!skipped) text += proof ? data.replace(/[\r\n\t\v]/g, ' ') : data;
      },
    },
    { decodeEntities: true },
  );
  // The parser slows down with every open tag. No real page nests this deep, so stop reading there.
  for (let at = 0; at < html.length && stack.length < 3000; at += 32_768)
    parser.write(html.slice(at, at + 32_768));
  parser.end();
  return text.replace(/[\u00ad\u200b\u2060\ufeff]/g, '')
    .replace(/\s+/g, (space, index, source) => {
      if (proof && space.includes('\n')) return '\n';
      if (proof && space.includes('\t')) return '\t';
      if (proof && space.includes('\v') && /\p{N}/u.test(source[index - 1])) return '\v';
      return ' ';
    }).trim();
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
