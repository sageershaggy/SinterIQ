import { decodeHTML } from 'entities';
import type { CompanyBrand } from '../shared/company-brand';
import { brandColours, isDark, near, parseColour } from './brand-colours';
import { renderLogo } from './brand-logo';

/** Fetches one style sheet or image. Null, or a rejection, skips it. */
export type BrandRequest = (url: string, kind: 'style' | 'image') => Promise<Buffer | null>;

const maxHtml = 2 * 1024 * 1024;
const maxCss = 1.5 * 1024 * 1024;
const maxLogos = 5;
const maxSheets = 4;

const otherCompanies =
  /(?:^|[^a-z])(?:partners?|clients?|customers?|testimonials?|trusted|badges?|awards?|certifi\w*|accredit\w*|iso|payments?|visa|mastercard|amex|paypal|stripe|sponsors?|vendors?|affiliates?|integrations?|press|campaigns?|app-?store|google-?play)(?![a-z])/i;
const logoWord = /logo(?!ut|n)|brand(?!s)|wordmark/i;
const uiIcon = /(?:^|[^a-z])(?:icon|menu|search|cart|arrow|close|flag|burger|chevron|user|phone)(?![a-z])/i;
const voidTags = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

interface Tag {
  name: string;
  attrs: Record<string, string>;
}
interface Page {
  base: string;
  jsonLd: string[];
  /** Best first. */
  logos: { url: string; rank: number }[];
  icons: string[];
  sheets: string[];
  inlineCss: string;
  themeColour: string;
  fontLinks: string[];
}

export function attributes(text: string) {
  const attrs: Record<string, string> = {};
  for (const m of text.slice(0, 20_000).matchAll(/([^\s=>/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g))
    attrs[m[1].toLowerCase()] ??= decodeHTML(m[2] ?? m[3] ?? m[4] ?? '').trim();
  return attrs;
}
const words = (attrs: Record<string, string>) =>
  [attrs.class, attrs.id, attrs.alt, attrs.title, attrs['aria-label'], attrs['data-testid']].join(' ');

/** Finds the `>` that ends a tag, ignoring any inside quotes. */
export function tagEnd(html: string, from: number) {
  const mark = /[>"']/g;
  mark.lastIndex = from;
  for (let m = mark.exec(html); m; m = mark.exec(html)) {
    if (m[0] === '>') return m.index;
    const close = html.indexOf(m[0], m.index + 1);
    if (close < 0) return -1;
    mark.lastIndex = close + 1;
  }
  return -1;
}

const absolute = (raw: string, base: string) => {
  try {
    const url = new URL(raw, base);
    return /^https?:$/.test(url.protocol) && url.href.length < 2000 ? url.href : '';
  } catch {
    return '';
  }
};
const host = (url: string) => new URL(url).hostname.replace(/^www\./, '');

// Alone, these say nothing about which company it is.
const commonWord =
  /^(?:the|al|el|a|an|new|first|best|star|royal|golden|modern|advanced|smart|general|national|international|global|world|united|universal|group|company|emirates|emirati|uae|dubai|abu|dhabi|sharjah|ajman|gulf|arab|arabian|middle|east|eastern|western|oriental|orient|prime|premier|elite|super|digital|tech|design|home|city|llc|ltd|limited|inc|incorporated|corp|corporation|co|plc|llp|gmbh|sarl|srl|sas|spa|sa|ag|kg|bv|nv|ab|oy|pty|lda|ltda|bhd|sdn|pte|jsc|spc|saog|saoc|bsc|pvt|private|fze|fzco|fzc|fz|fzllc|dmcc|wll|pjsc|psc|est|establishment|branch|holding|holdings|trading|service|services|solutions|contracting|enterprise|enterprises|industries|industrial|technologies|technology|systems|consulting|consultants|consultancy|business|and|for|of)$/i;

/** The names a company's own files are likely to carry, from its domain and its saved name. */
function ownNames(pageUrl: string, company: string) {
  const plain = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
  const labels = host(pageUrl).split('.').slice(0, -1);
  if (labels.length > 1 && /^(?:com?|gov|org|net|ac|edu)$/.test(labels.at(-1)!)) labels.pop();
  const first = company.split(/\s+/).map(plain).find((word) => word && !commonWord.test(word)) ?? '';
  const names = [plain(labels.at(-1) ?? ''), plain(company), first];
  const list = names.filter((name) => name.length >= 3);
  return (text: string) => {
    const found = plain(text);
    return list.some((name) => found.includes(name));
  };
}

function isHome(href: string, base: string, pageUrl: string) {
  const url = absolute(href, base);
  if (!url || host(url) !== host(pageUrl) || href.startsWith('#')) return false;
  const path = new URL(url).pathname;
  return (
    path === new URL(pageUrl).pathname ||
    /^(?:\/[a-z]{2}(?:[-_][a-z]{2})?){0,2}\/?(?:home|index)?(?:\.\w{3,5})?\/?$/i.test(path)
  );
}

function scan(html: string, pageUrl: string, company: string): Page {
  const page: Page = {
    base: pageUrl, jsonLd: [], logos: [], icons: [], sheets: [], inlineCss: '', themeColour: '', fontLinks: [],
  };
  const ours = ownNames(pageUrl, company);
  const found: { url: string; rank: number }[] = [];
  const icons: { url: string; size: number }[] = [];
  const open: (Tag & { header: boolean; other: boolean; link: string | null })[] = [];

  let considered = 0;
  function consider(url: string, own: string) {
    if (++considered > 1000) return;
    const parent = open.at(-1);
    const file = url.startsWith('data:') ? '' : url.split(/[?#]/)[0].split('/').slice(-2).join('/');
    const around = open.slice(-3).map((tag) => words(tag.attrs)).join(' ');
    if (parent?.other || otherCompanies.test(own + ' ' + file)) return;
    const named = ours(own + ' ' + file.split('/').at(-1));
    // Only the image itself can say so. A menu corner called the logo or the brand may hold anything.
    const marked = /logo(?!ut|n)|wordmark/i.test(own + ' ' + file.split('/').at(-1));
    const hinted = logoWord.test(own + ' ' + file + ' ' + around);
    const link = parent?.link ?? null;
    const home = link !== null && isHome(link, page.base, pageUrl);
    let rank = 0;
    if (home && marked) rank = parent!.header ? 1 : 2;
    else if (home && hinted) rank = 3;
    else if (home && (named || (parent!.header && !uiIcon.test(own + ' ' + file)))) rank = 3;
    else if (hinted && named) rank = 4;
    // A header can also hold campaigns and menus, which link somewhere else.
    else if (hinted && parent?.header && link === null) rank = 5;
    if (rank) found.push({ url, rank });
  }

  let at = 0;
  // Large pages have a few thousand tags. The limits keep a hostile one from holding up the server.
  for (let tags = 0; tags < 60_000; tags++) {
    const start = html.indexOf('<', at);
    if (start < 0) break;
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const opening = /^<(\/?)([a-zA-Z][\w:-]*)/.exec(html.slice(start, start + 40));
    if (!opening) {
      at = start + 1;
      continue;
    }
    const end = tagEnd(html, start + opening[0].length);
    if (end < 0) break;
    at = end + 1;
    const name = opening[2].toLowerCase();
    if (opening[1]) {
      // Tolerate unclosed tags, but only look back a little so odd markup stays cheap.
      for (let i = open.length - 1; i >= Math.max(0, open.length - 30); i--)
        if (open[i].name === name) {
          open.length = i;
          break;
        }
      continue;
    }
    const attrs = attributes(html.slice(start + opening[0].length, end));
    if (name === 'script' || name === 'style' || name === 'svg' || name === 'noscript' || name === 'template') {
      if (html[end - 1] === '/') continue;
      if (name === 'noscript') continue;
      const close = closing(html, name, at);
      if (close < 0) break;
      const body = html.slice(at, close);
      if (name === 'script' && /ld\+json/i.test(attrs.type ?? '')) page.jsonLd.push(body.slice(0, 200_000));
      if (name === 'style' && !/print/i.test(attrs.media ?? '')) page.inlineCss += body + '\n';
      if (name === 'svg' && close - start < 100_000 && !uiIcon.test(words(attrs))) {
        const title = /<title[^<>]{0,200}>([^<]{0,100})/i.exec(body)?.[1] ?? '';
        consider(
          'data:image/svg+xml;base64,' + Buffer.from(html.slice(start, close) + '</svg>').toString('base64'),
          words(attrs) + ' ' + title,
        );
      }
      at = close;
      continue;
    }
    if (name === 'base' && attrs.href) page.base = absolute(attrs.href, pageUrl) || pageUrl;
    else if (name === 'meta' && attrs.name?.toLowerCase() === 'theme-color') page.themeColour ||= attrs.content ?? '';
    else if (name === 'link' && attrs.href) {
      const rel = (attrs.rel ?? '').toLowerCase();
      if (/\bstylesheet\b/.test(rel)) {
        if (/fonts\.googleapis\.com/i.test(attrs.href)) page.fontLinks.push(attrs.href);
        else if (!/print/i.test(attrs.media ?? '')) page.sheets.push(attrs.href);
      } else if (/apple-touch-icon|\bicon\b/.test(rel) && !/mask-icon/.test(rel)) {
        const size = parseInt(attrs.sizes ?? '') || (/apple/.test(rel) ? 180 : 0);
        if (size >= 96 || /\.svg(?:$|\?)/i.test(attrs.href)) icons.push({ url: attrs.href, size });
      }
    } else if (name === 'img') {
      const src =
        [attrs['data-src'], attrs['data-lazy-src'], attrs.src].find((v) => v && !/^data:image\/(?:gif|svg)/i.test(v)) ??
        (attrs['data-srcset'] ?? attrs.srcset ?? '').split(/[\s,]/).find(Boolean) ??
        attrs.src;
      if (src) consider(src, words(attrs));
    } else if (name === 'body' || name === 'html') page.inlineCss += `${name}{${attrs.style ?? ''}}\n`;
    if (voidTags.has(name) || html[end - 1] === '/' || open.length >= 2000) continue;
    const parent = open.at(-1);
    const label = words(attrs);
    open.push({
      name,
      attrs,
      header:
        parent?.header || name === 'header' || attrs.role === 'banner' ||
        /(?:^|[^a-z])(?:header|navbar|masthead|top-?bar)(?![a-z])/i.test((attrs.class ?? '') + ' ' + (attrs.id ?? '')),
      other: parent?.other || (name !== 'body' && name !== 'html' && otherCompanies.test(label)),
      link: name === 'a' ? (attrs.href ?? '') : (parent?.link ?? null),
    });
  }
  page.logos = found.sort((a, b) => a.rank - b.rank);
  page.icons = icons.sort((a, b) => b.size - a.size).map((item) => item.url);
  return page;
}

function closing(html: string, name: string, from: number) {
  const end = new RegExp('</' + name + '(?=[\\s>])', 'gi');
  end.lastIndex = from;
  return end.exec(html)?.index ?? -1;
}

/** The logo an organisation declares for itself. Nested publishers, authors and reviews are not read. */
function declaredLogos(blocks: string[], pageUrl: string, company: string) {
  const ours = ownNames(pageUrl, company);
  const logos: string[] = [];
  const named: string[] = [];
  for (const block of blocks.slice(0, 10)) {
    let data: unknown;
    try {
      data = JSON.parse(block);
    } catch {
      continue;
    }
    const top = [data].flat() as Record<string, unknown>[];
    for (const item of top.flatMap((x) => [x, ...[x?.['@graph'] ?? []].flat()]) as Record<string, unknown>[]) {
      if (!item || typeof item !== 'object') continue;
      if (!/organi[sz]ation|business|corporation|store|hotel|restaurant|company/i.test(String(item['@type']))) continue;
      const site = typeof item.url === 'string' ? absolute(item.url, pageUrl) : '';
      if (site && host(site) !== host(pageUrl)) continue;
      const logo = [item.logo].flat()[0] as string | { url?: unknown; contentUrl?: unknown } | undefined;
      const url = typeof logo === 'string' ? logo : (logo?.url ?? logo?.contentUrl);
      if (typeof url !== 'string' || !url) continue;
      if (site) logos.push(url);
      // Without an address it may be someone else, so it has to carry the name.
      else if (ours(String(item.name ?? ''))) named.push(url);
    }
  }
  return [...logos, ...named];
}

interface Rule {
  selector: string;
  body: string;
}
function cssRules(css: string): Rule[] {
  const text = css
    .slice(0, maxCss)
    .split('/*')
    .map((part, i) => (i ? part.split('*/').slice(1).join('*/') : part))
    .join('');
  const rules: Rule[] = [];
  const open: { selector: string; skip: boolean; nested: boolean }[] = [];
  let start = 0;
  for (const mark of text.matchAll(/[{}]/g)) {
    // Far beyond a real site. Stops a hostile sheet from filling the memory.
    if (rules.length >= 30_000 || open.length > 50) break;
    const chunk = text.slice(start, mark.index);
    start = mark.index + 1;
    if (mark[0] === '{') {
      const selector = chunk.slice(chunk.lastIndexOf(';') + 1).trim().slice(0, 400);
      const parent = open.at(-1);
      if (parent) parent.nested = true;
      const skip = /^@(?:media[^]*(?:print|scheme:\s*dark)|(?:-\w+-)?keyframes|font-face)/i.test(selector);
      open.push({ selector, skip: skip || Boolean(parent?.skip), nested: false });
    } else {
      const rule = open.pop();
      if (rule && !rule.skip && !rule.nested && chunk.includes(':')) rules.push({ selector: rule.selector, body: chunk });
    }
  }
  return rules;
}

// Bootstrap and WordPress ship these to every site, so they say nothing about the company.
const defaultColours = new Set(
  ('0d6efd 0a58ca 0b5ed7 007bff 0056b3 0069d9 6610f2 6f42c1 d63384 e83e8c dc3545 bb2d3b c82333 bd2130 fd7e14 ' +
    'ffc107 ffca2c e0a800 198754 157347 28a745 218838 1e7e34 20c997 0dcaf0 31d2f2 17a2b8 138496 f78da7 cf2e2e ' +
    'ff6900 fcb900 7bdcb5 00d084 8ed1fc 0693e3 9b51e0 007cba 006ba1 005a87 86b7fe b6d4fe 084298 b3d7ff 117a8b 428bca 337ab7 23527c d9534f 5cb85c ' +
    'f0ad4e 5bc0de 0000ee 551a8b')
    .split(' ')
    .map((hex) => '#' + hex),
);
const statusRule = /error|danger|success|warning|alert|invalid|(?:^|[^a-z])wp-|swiper|cookie|facebook|twitter|whatsapp|instagram|linkedin|youtube/i;
const iconFont =
  /awesome|material (?:icons|symbols)|icon|glyph|dashicons|elementor|icomoon|themify|slick|swiper|etmodules|star|woocommerce/i;
const genericFont =
  /^(?:serif|sans-serif|monospace|cursive|fantasy|inherit|initial|unset|revert|normal|none|ui-[\w-]+|emoji|math|var\b.*|[\d.].*|.*(?:emoji|fallback|symbol))$/i;
const systemFont = /^(?:-apple-system|system-ui|blinkmacsystemfont|segoe ui)$/i;

function fontName(stack: string) {
  for (const raw of stack.replace(/!important/i, '').split(',').slice(0, 10)) {
    const name = raw.trim().replace(/^["']|["']$/g, '').trim();
    if (systemFont.test(name)) return '';
    if (!name || genericFont.test(name) || iconFont.test(name)) continue;
    const clean = name.replace(/_/g, ' ').replace(/[^A-Za-z0-9 -]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (clean) return clean;
  }
  return '';
}

function readStyles(css: string, page: Pick<Page, 'themeColour' | 'fontLinks'>) {
  const rules = cssRules(css).map((rule) => ({
    selector: rule.selector,
    declarations: rule.body.split(';').flatMap((line) => {
      const colon = line.indexOf(':');
      if (colon < 1 || line.length > 600) return [];
      return [[line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim().slice(0, 200)] as const];
    }),
  }));
  const vars = new Map<string, string>();
  for (const rule of rules)
    for (const [name, value] of rule.declarations)
      if (name.startsWith('--') && (!vars.has(name) || /:root|^html|^body/.test(rule.selector))) vars.set(name, value);
  const resolved = new Map<string, string>();
  const resolve = (raw: string) => {
    const known = resolved.get(raw);
    if (known !== undefined) return known;
    let value = raw;
    for (let i = 0; i < 6 && value.includes('var('); i++)
      value = value
        .replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*(?:\([^()]*\))?))?\)/g, (_, name, fallback) => vars.get(name) ?? fallback ?? '')
        .slice(0, 300);
    resolved.set(raw, value);
    return value;
  };
  const coloursIn = (value: string) =>
    (resolve(value).match(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\([^()]*\)/gi) ?? []).flatMap((c) => parseColour(c) ?? []);

  const weights = new Map<string, number>();
  const add = (hex: string, weight: number) => {
    if (!defaultColours.has(hex)) weights.set(hex, (weights.get(hex) ?? 0) + weight);
  };
  const theme = parseColour(page.themeColour);
  if (theme) add(theme, 30);
  for (const [name, value] of vars) {
    if (/^--(?:wp--preset|bs-)/.test(name)) continue;
    const weight = /brand|primary/.test(name) ? 15 : /accent|secondary|theme/.test(name) ? 10 : 0;
    if (weight) for (const hex of coloursIn(value)) add(hex, weight / (/hover|light|dark|\d{2,}/.test(name) ? 3 : 1));
  }
  let background = '';
  const fonts = { heading: '', body: '' };
  for (const { selector, declarations } of rules) {
    const parts = selector.split(',').map((part) => part.trim().toLowerCase());
    const isPage = parts.some((part) => /^(?:html|body|:root)$/.test(part));
    const isHeading = parts.some((part) => /^h[1-3]$/.test(part));
    const weight = /btn|button|(?:^|[\s,>])a(?:$|[\s,:.])|header|nav|(?:^|[\s,>])h[1-3]\b/i.test(selector) ? 3 : 1;
    for (const [name, value] of declarations) {
      if (/^background(?:-color)?$/.test(name) && isPage) {
        const plain = resolve(value).replace(/!important/i, '').trim();
        background = parseColour(plain) ?? coloursIn(value)[0] ?? background;
      }
      if (/^(?:background(?:-color)?|color|border(?:-\w+)?-color|fill)$/.test(name) && !statusRule.test(selector))
        for (const hex of coloursIn(value)) add(hex, /^(?:background|fill)/.test(name) ? weight * 1.5 : weight);
      if (name !== 'font-family' && name !== 'font') continue;
      if (!isHeading && !isPage && !parts.includes('p')) continue;
      const stack = resolve(value);
      const family = fontName(name === 'font' ? stack.replace(/^[^,]*?\d[\w.%]*(?:\s*\/\s*[\w.%]+)?\s+/, '') : stack);
      if (isHeading) fonts.heading ||= family;
      if (isPage || parts.includes('p')) fonts.body ||= family;
    }
  }
  const linked = page.fontLinks
    .slice(0, 5)
    .flatMap((href) => {
      try {
        return new URL(href, 'https://fonts.googleapis.com').searchParams.getAll('family');
      } catch {
        return [];
      }
    })
    .flatMap((value) => value.split('|'))
    .map((value) => fontName(value.split(':')[0]))
    .filter(Boolean);
  fonts.heading ||= linked[0] ?? '';
  fonts.body ||= linked.find((name) => name !== fonts.heading) ?? linked[0] ?? '';
  return {
    colours: brandColours(weights),
    theme: background ? (isDark(background) ? ('dark' as const) : ('light' as const)) : null,
    fonts,
  };
}

/** Puts a confirmed logo colour first, and uses the logo when the site's styles say little. */
export function combineColours(styles: string[], logo: string[]) {
  const shared = styles.find((hex) => logo.some((other) => near(hex, other)));
  const ordered = [...(shared ? [shared] : styles.length < 2 ? logo : []), ...styles, ...logo];
  return ordered.filter((hex, i) => ordered.findIndex((other) => near(hex, other)) === i).slice(0, 5);
}

/** Reads a company's look from its home page. All input is untrusted, and no AI is used. */
export async function collectBrand(
  rawHtml: string,
  pageUrl: string,
  request: BrandRequest,
  options: { company?: string; accept?: (png: Buffer) => boolean } = {},
) {
  const page = scan(rawHtml.slice(0, maxHtml), pageUrl, options.company ?? '');
  const load = async (url: string, kind: 'style' | 'image') => {
    if (url.startsWith('data:')) {
      const data = /^data:image\/[\w.+-]+(?:;charset=[\w-]+)?(;base64)?,/i.exec(url);
      if (!data) return null;
      const body = url.slice(data[0].length);
      try {
        return data[1] ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body));
      } catch {
        return null;
      }
    }
    return request(url, kind).catch(() => null);
  };
  const sheetRank = (url: string) =>
    (/theme|style|main|custom|global|brand|app/i.test(url) ? 0 : 2) + (/plugin|vendor|cookie/i.test(url) ? 1 : 0);
  const sheets = [...new Set(page.sheets.map((url) => absolute(url, page.base)))]
    .filter((url) => url && !iconFont.test(url))
    .sort((a, b) => sheetRank(a) - sheetRank(b))
    .slice(0, maxSheets);

  async function findLogo() {
    // A home link that says it is the logo comes first, then what the site declares.
    const marked = page.logos.filter((item) => item.rank <= 2).slice(0, 3);
    const candidates = [
      ...marked.map((item) => item.url),
      ...declaredLogos(page.jsonLd, pageUrl, options.company ?? ''),
      ...page.logos.filter((item) => !marked.includes(item)).map((item) => item.url),
      ...page.icons,
    ];
    const urls = candidates.map((url) => (url.startsWith('data:') ? url : absolute(url, page.base)));
    for (const url of [...new Set(urls)].filter(Boolean).slice(0, maxLogos)) {
      const bytes = await load(url, 'image');
      const image = bytes && (await renderLogo(bytes));
      if (image && (options.accept?.(image.png) ?? true)) return { ...image, source_url: url.startsWith('data:') ? '' : url };
    }
    return null;
  }
  const [logo, ...styles] = await Promise.all([
    findLogo(),
    ...sheets.map(async (url) => (await load(url, 'style'))?.toString('utf8') ?? ''),
  ]);
  const { colours, theme, fonts } = readStyles(page.inlineCss + '\n' + styles.join('\n'), page);
  return {
    brand: {
      logo: logo && { source_url: logo.source_url, width: logo.width, height: logo.height, light: logo.light },
      colours: combineColours(colours, logo?.colours ?? []),
      theme,
      fonts,
    } satisfies CompanyBrand,
    logo_png: logo?.png ?? null,
    /** Kept apart, so removing a wrong logo also removes its colours. */
    style_colours: colours,
    logo_colours: logo?.colours ?? [],
  };
}
