import { Parser } from 'htmlparser2';
import { isHiddenPart } from './visible-text';

/** Give the extractor only text, real links and explicitly published addresses. */
export function publishedHtml(page: string) {
  const parts: string[] = [];
  const text = (value: string) => parts.push(value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('=', '&#61;').replaceAll('"', '&quot;'));
  const address = (email: string) => {
    if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) return;
    parts.push(' ');
    text(email);
    parts.push(' ');
  };
  let hidden = 0;
  let json: string | undefined;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (hidden) { hidden++; return; }
      if (name === 'script' && /^application\/ld\+json(?:\s*;.*)?$/i.test(attrs.type?.trim() ?? ''))
        json = '';
      // Stricter than page text: an address a visitor may never see is often there to catch robots.
      if (/^(title|textarea|xmp)$/.test(name) || isHiddenPart(name, attrs) || 'hidden' in attrs || /(?:^|;)\s*visibility\s*:\s*hidden\b/i.test(attrs.style ?? '')) {
        parts.push(' ');
        hidden = 1;
        return;
      }
      const href = name === 'a' ? attrs.href?.trim() : '';
      if (href && /^(?:mailto:|tel:|https?:|\/\/)/i.test(href)) {
        parts.push('<a href="');
        text(href);
        parts.push('">');
      } else if (/^[a-z][a-z0-9-]*$/.test(name)) parts.push('<' + name + '>');
      const hex = attrs['data-cfemail'] ?? href?.match(/\/cdn-cgi\/l\/email-protection#([\da-f]+)$/i)?.[1];
      if (hex && /^(?:[\da-f]{2}){6,255}$/i.test(hex)) {
        const [mask, ...codes] = Buffer.from(hex, 'hex');
        address(String.fromCharCode(...codes.map(code => code ^ mask)));
      }
    },
    ontext(value) {
      if (json !== undefined) json += value;
      else if (!hidden) text(value);
    },
    onclosetag(name, implied) {
      if (!hidden) {
        if (name !== 'wbr' && /^[a-z][a-z0-9-]*$/.test(name)) parts.push('</' + name + '>');
        return;
      }
      if (--hidden) return;
      if (json !== undefined) {
        if (!implied) {
          try {
            const pending: unknown[] = [JSON.parse(json)];
            while (pending.length) {
              const item = pending.pop();
              if (!item || typeof item !== 'object') continue;
              for (const [key, value] of Object.entries(item)) {
                if (key === 'email') {
                  for (const email of Array.isArray(value) ? value : [value])
                    if (typeof email === 'string') address(email.trim().replace(/^mailto:/i, ''));
                } else if (value && typeof value === 'object') pending.push(value);
              }
            }
          } catch { /* Invalid structured data is not proof. */ }
        }
        json = undefined;
      }
      parts.push(' ');
    },
  });
  parser.end(page);
  return parts.join('');
}
