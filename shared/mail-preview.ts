import { DomUtils, parseDocument } from 'htmlparser2';

export const mailApps = {
  gmail: 'Gmail',
  outlookWeb: 'Outlook (web)',
  outlookDesktop: 'Outlook (desktop)',
  yahoo: 'Yahoo',
  apple: 'Apple Mail',
};
export type MailApp = keyof typeof mailApps;
export const gmailLimit = 102 * 1024;
type Rule = (name: string, value: string, tag: string) => string | null;

// These operate only on IMT's sanitized, inline-styled table documents. They model
// a few client differences, never serve as an HTML sanitizer or change sent mail.
const gmail: Rule = (name, value) => (/^(position|float)$/.test(name) ? null : value);

// Webmail rewrites unsupported positioning. See caniemail.com/features/css-position/
// and /features/css-display-flex/ for the Yahoo inline-flex exception.
const outlookWeb: Rule = (name, value) =>
  name === 'position' && value !== 'sticky' ? null : value;
const yahoo: Rule = (name, value) =>
  (name === 'position' && value !== 'relative') || (name === 'display' && value === 'inline-flex')
    ? null
    : value;
const apple: Rule = (_, value) => value; // Keep browser layout and web fonts.

// Classic Outlook uses Word. Keep HTML table widths, lose CSS-only layout,
// decorative backgrounds and margins on containers. Use a local fallback font.
const outlookDesktop: Rule = (name, value, tag) => {
  if (
    /^(border(-\w+)*-radius|max-width|background-image|position|float|grid.*|flex.*)$/.test(name) ||
    (name === 'background' && /url\(|gradient\(/i.test(value)) ||
    (name.startsWith('margin') && /^(div|table|td|img|blockquote)$/.test(tag)) ||
    (name === 'display' && /grid|flex/i.test(value))
  )
    return null;
  if (name === 'font-family') return 'Arial, sans-serif';
  return value;
};
const rules = { gmail, outlookWeb, outlookDesktop, yahoo, apple };

// Approximate the client's dark palette for the solid hex colours IMT emits.
// Avoid a filter on the entire frame, which would also invert photos and logos.
const palettes = {
  gmail: ['#202124', '#e8eaed'],
  outlookWeb: ['#242424', '#f5f5f5'],
  outlookDesktop: ['#1f1f1f', '#eeeeee'],
  yahoo: ['#23202c', '#f0edf5'],
  apple: ['#1c1c1e', '#f2f2f7'],
};
function darkColor(name: string, value: string, app: MailApp) {
  const bg = /^(background(-color)?|bgcolor)$/.test(name);
  if (!bg && name !== 'color') return value;
  const hex = value
    .toLowerCase()
    .replace(/^white$/, '#fff')
    .replace(/^black$/, '#000')
    .replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
  if (!/^#[0-9a-f]{6}$/.test(hex)) return value;
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((part) => parseInt(part, 16));
  const light = 0.299 * r + 0.587 * g + 0.114 * b;
  return bg && light > 170 ? palettes[app][0] : !bg && light < 155 ? palettes[app][1] : value;
}

const blank = (s: string) => !s.replace(/[\s\u200b\ufeff]/g, '');
function issuesFor(doc: ReturnType<typeof parseDocument>, clipped: boolean, previewLine: string) {
  const issues: string[] = [];
  if (clipped) issues.push('Gmail clips messages over 102 KB.');
  if (DomUtils.getElementsByTagName('img', doc).some((el) => blank(el.attribs.alt ?? '')))
    issues.push('An image has no alt text.');
  if (DomUtils.getElementsByTagName('a', doc).some((el) => blank(DomUtils.textContent(el))))
    issues.push('A link has no text.');
  const gap = [doc, ...DomUtils.findAll(() => true, doc.children)].some((parent) => {
    let run = 0;
    return parent.children.some((child) => {
      if (child.type === 'text' && blank(child.data)) return false;
      const empty =
        child.type === 'tag' &&
        (child.name === 'br' ||
          (child.name === 'p' &&
            blank(DomUtils.textContent(child)) &&
            !DomUtils.getElementsByTagName('img', child).length));
      run = empty ? run + 1 : 0;
      return run >= 3;
    });
  });
  if (gap) issues.push('Several empty lines or paragraphs leave a large gap.');
  if (blank(previewLine)) issues.push('Add preview text for the inbox.');
  return issues;
}

export function mailPreview(
  html: string,
  previewLine: string,
  app: MailApp,
  dark: boolean,
  expanded = false,
) {
  // Preview data URLs travel as separate MIME parts. Count a short CID in
  // their place so an uploaded logo alone cannot cause Gmail clipping.
  const images: string[] = [];
  const compact = html.replace(
    /src="(data:image\/[^"]+)"/gi,
    (_, src: string) => 'src="cid:preview-' + (images.push(src) - 1) + '@imt"',
  );
  const bytes = new TextEncoder().encode(compact);
  const over = bytes.length > gmailLimit;
  const clipped = over && app === 'gmail' && !expanded;
  const full = parseDocument(compact);
  const issues = issuesFor(full, over, previewLine);
  const doc = clipped
    ? parseDocument(new TextDecoder().decode(bytes.subarray(0, gmailLimit), { stream: true }))
    : full;
  const rule = rules[app];
  for (const el of DomUtils.findAll(() => true, doc.children)) {
    const attrs = el.attribs;
    // Model the conservative Gmail context that drops embedded styles.
    if (el.name === 'style' && (app === 'gmail' || app === 'outlookDesktop')) {
      DomUtils.removeElement(el);
      continue;
    }
    if (el.name === 'a' && attrs.href !== undefined) {
      attrs.title = attrs.href;
      delete attrs.href;
    }
    if (el.name === 'img' && attrs.src?.startsWith('cid:preview-'))
      attrs.src = images[parseInt(attrs.src.slice(12), 10)] ?? '';
    if (app === 'outlookDesktop') delete attrs.background;
    if (dark && attrs.bgcolor) attrs.bgcolor = darkColor('bgcolor', attrs.bgcolor, app);
    if (el.name === 'body' && dark)
      attrs.style =
        'background:' + palettes[app][0] + ';color:' + palettes[app][1] + ';' + (attrs.style ?? '');
    if (attrs.style) {
      attrs.style = attrs.style
        .split(';')
        .flatMap((part) => {
          const colon = part.indexOf(':');
          if (colon < 1) return [];
          const name = part.slice(0, colon).trim().toLowerCase();
          const value = rule(name, part.slice(colon + 1).trim(), el.name);
          if (!value) return [];
          return [name + ':' + (dark ? darkColor(name, value, app) : value)];
        })
        .join(';');
    }
  }
  const body = DomUtils.getOuterHTML(doc, { encodeEntities: 'utf8' });
  const notice =
    '<p style="font:13px Arial;padding:12px">[Message clipped] View entire message</p>';
  const colors = dark ? palettes[app] : ['#fff', '#222'];
  const theme = 'background:' + colors[0] + ';color:' + colors[1] + ';';
  const framed = body.includes('<body') ? body : '<body style="' + theme + '">' + body + '</body>';
  return {
    html: clipped
      ? framed.includes('</body>')
        ? framed.replace('</body>', notice + '</body>')
        : framed + notice
      : framed,
    issues,
    clipped,
  };
}
