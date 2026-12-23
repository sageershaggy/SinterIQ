import { resolve } from 'node:path';
import { decodeHTML } from 'entities';
import { brandColours } from './brand-colours';

const maxRaster = 1024 * 1024;
const maxSvg = 300 * 1024;
const maxPng = 200 * 1024;
const box = { width: 400, height: 200 };

export interface RenderedLogo {
  png: Buffer;
  width: number;
  height: number;
  light: boolean;
  colours: string[];
}

export function rasterKind(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif';
  return '';
}

/** The one frame size of a JPEG, read the way decoders do. Null for anything unusual, such as two frames. */
function jpegSize(bytes: Buffer) {
  let size: { width: number; height: number } | null = null;
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return null;
    // Any number of fill bytes may come before a marker.
    while (bytes[at + 1] === 0xff) at++;
    if (at + 9 >= bytes.length) return null;
    const marker = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);
    if (marker === 0xda) return size;
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9) || length < 2) return null;
    if (marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size) return null;
      size = { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    }
    at += 2 + length;
  }
  return null;
}
export function rasterSize(bytes: Buffer, type: string) {
  if (type === 'image/jpeg') return jpegSize(bytes);
  if (type === 'image/gif') return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  return bytes.toString('latin1', 12, 16) === 'IHDR'
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : null;
}

// Shapes, text and flat paint only. Everything that can load a file (image, feImage, foreignObject,
// script) or multiply work when nested (pattern, filter, marker) is left out rather than cleaned.
const svgTags = new Map(
  (
    'svg g defs symbol use path rect circle ellipse line polyline polygon text tspan title desc style ' +
    'linearGradient radialGradient stop clipPath mask'
  )
    .split(' ')
    .map((tag) => [tag.toLowerCase(), tag]),
);
const nestedPaint = /clip-path|mask|filter|marker|stroke-dash/;
const maxUses = 12;
const maxElements = 5000;
// Every clip or mask in use draws its shapes again.
const maxClips = 40;
const maxClipWork = 20_000;

/** Rebuilds an SVG from allowed tags and attributes. Returns '' when it cannot be trusted. */
export function cleanSvg(source: string): string {
  if (source.length > maxSvg || /<!(?:doctype|entity)/i.test(source)) return '';
  let out = '';
  let elements = 0;
  let uses = 0;
  let clipping = 0;
  let clips = 0;
  let style = false;
  const open: string[] = [];
  const localUrls = (value: string) =>
    /url\s*\(/i.test(value) ? /^\s*url\(\s*['"]?#[\w.:-]+['"]?\s*\)[\w\s#().,%-]*$/i.test(value) : true;
  const css = (text: string) =>
    // Escapes could hide a name from the checks below.
    /[\\@<]/.test(text)
      ? ''
      : text
          .split('/*')
          .map((part, i) => (i ? part.split('*/').slice(1).join('*/') : part))
          .join('')
          .split(/([{};])/)
          .map((part) => {
            const colon = part.indexOf(':');
            if (colon < 0 || !/url|clip-path|mask|filter|marker|stroke-dash/i.test(part)) return part;
            return nestedPaint.test(part.slice(0, colon).toLowerCase()) || !localUrls(part.slice(colon + 1))
              ? ''
              : part;
          })
          .join('');
  const text = (value: string) => value.replace(/&(?!#?\w+;)/g, '&amp;');

  // Split on tag starts, so an unclosed tag or quote never rescans the rest of the file.
  const parts = source.replace(/^\ufeff/, '').split('<');
  for (let i = 1; i < parts.length; i++) {
    let part = parts[i];
    if (part.startsWith('!--')) {
      while (!part.includes('-->') && i + 1 < parts.length) part = parts[++i];
      continue;
    }
    if (part.startsWith('?')) continue;
    if (part.startsWith('![CDATA[')) {
      if (style) out += css(part.slice(8).split(']]>')[0]);
      continue;
    }
    const tag = /^(\/?)([a-zA-Z][\w:-]*)/.exec(part);
    if (!tag) return '';
    const name = svgTags.get(tag[2].replace(/^svg:/i, '').toLowerCase());
    if (tag[1]) {
      if (!name) continue;
      if (open.pop() !== name) return '';
      if (name === 'clipPath' || name === 'mask') clipping--;
      if (name === 'style') style = false;
      out += `</${name}>`;
      if (open.length && ['text', 'tspan'].includes(open.at(-1)!)) out += text(part.slice(part.indexOf('>') + 1));
      continue;
    }
    let at = tag[0].length;
    let attributes = '';
    const attribute = /\s*([^\s=>/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?|\s*\/(?!>)/y;
    for (;;) {
      attribute.lastIndex = at;
      const found = attribute.exec(part);
      if (!found) break;
      at = attribute.lastIndex;
      if (!found[1]) continue;
      const key = found[1].toLowerCase();
      const value = decodeHTML(found[2] ?? found[3] ?? found[4] ?? '');
      if (key === 'xmlns' || key.startsWith('xmlns:') || key.startsWith('on')) continue;
      let kept = value;
      if (key === 'href' || key === 'xlink:href') {
        if (!/^#[\w.:-]+$/.test(value)) continue;
        attributes += ` href="${value}"`;
        continue;
      }
      if (key.includes(':')) continue;
      if (key === 'style') kept = css(value);
      else if (/^(?:filter|marker|stroke-dash)/.test(key)) continue;
      else if ((key === 'clip-path' || key === 'mask') && clipping) continue;
      else if (!localUrls(value)) continue;
      if (key === 'clip-path' || key === 'mask') clips++;
      attributes += ` ${found[1]}="${kept
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;')}"`;
    }
    const end = /^\s*(\/?)>/.exec(part.slice(at));
    if (!end) return '';
    const closed = Boolean(end[1]);
    if (!name) {
      // Skip a dropped element together with everything inside it.
      if (closed) continue;
      const full = tag[2].toLowerCase();
      let depth = 1;
      while (depth && ++i < parts.length) {
        const inner = /^(\/?)([\w:-]+)[^>]*?(\/?)>/.exec(parts[i]);
        if (inner?.[2].toLowerCase() === full && !inner[3]) depth += inner[1] ? -1 : 1;
      }
      continue;
    }
    if (++elements > maxElements || (name === 'use' && ++uses > maxUses) || open.length > 100) return '';
    if (!open.length) {
      if (name !== 'svg' || out) return '';
      attributes += ' xmlns="http://www.w3.org/2000/svg"';
    }
    out += `<${name}${attributes}${closed ? '/' : ''}>`;
    if (closed) continue;
    open.push(name);
    if (name === 'clipPath' || name === 'mask') clipping++;
    style = name === 'style';
    const body = part.slice(at + end[0].length);
    if (style) out += css(body);
    else if (name === 'text' || name === 'tspan') out += text(body);
  }
  if (clips > maxClips || clips * elements * (uses + 1) > maxClipWork) return '';
  return open.length || !out ? '' : out;
}

/**
 * Turns an untrusted image into a small PNG of our own making. The original bytes are never kept.
 * Dimensions are read before decoding, and nothing is ever loaded from a file or the network.
 */
export async function renderLogo(bytes: Buffer): Promise<RenderedLogo | null> {
  if (!bytes.length || bytes.length > maxRaster) return null;
  const type = rasterKind(bytes);
  let svg: string;
  if (type) {
    let size;
    try {
      size = rasterSize(bytes, type);
    } catch {
      return null; // Cut off or malformed.
    }
    if (!size || Math.min(size.width, size.height) < 16 || Math.max(size.width, size.height) > 4000)
      return null;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}"><image href="data:${type};base64,${bytes.toString('base64')}" width="${size.width}" height="${size.height}"/></svg>`;
  } else {
    svg = cleanSvg(bytes.toString('utf8'));
    if (!svg) return null;
  }
  try {
    const { Resvg } = await import('@resvg/resvg-js');
    const options = {
      font: {
        fontFiles: [resolve('server/assets/fonts/Inter_700Bold.ttf')],
        loadSystemFonts: false,
        defaultFontFamily: 'Inter',
      },
      logLevel: 'off' as const,
    };
    const { width, height } = new Resvg(svg, options);
    if (!(width > 0 && height > 0) || width > 20_000 || height > 20_000) return null;
    // Small vector logos are drawn larger. Raster logos are never enlarged.
    const scale = Math.min(type ? 1 : 4, box.width / width, box.height / height);
    const image = new Resvg(svg, {
      ...options,
      fitTo: { mode: 'width', value: Math.max(1, Math.floor(width * scale)) },
    }).render();
    if (image.width > box.width || image.height > box.height) return null;
    const pixels = image.pixels;
    const counts = new Map<number, number>();
    let seen = 0;
    let lightPixels = 0;
    let darkPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = pixels[i + 3];
      if (alpha < 128) continue;
      seen++;
      // Pixels are premultiplied.
      const [r, g, b] = [0, 1, 2].map((n) => Math.min(255, Math.round((pixels[i + n] * 255) / alpha)));
      if (Math.min(r, g, b) > 200) lightPixels++;
      else if (0.299 * r + 0.587 * g + 0.114 * b < 90) darkPixels++;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    // Nothing visible, or one flat block: a placeholder rather than a logo.
    if (seen < 20 || (counts.size === 1 && seen === pixels.length / 4)) return null;
    const png = Buffer.from(image.asPng());
    if (png.length > maxPng) return null;
    const colours = [...counts]
      .filter(([, count]) => count > seen / 100)
      .map(([key, count]): [string, number] => [
        '#' +
          [key >> 10, (key >> 5) & 31, key & 31]
            .map((n) => Math.round((n * 255) / 31).toString(16).padStart(2, '0'))
            .join(''),
        count,
      ]);
    return {
      png,
      width: image.width,
      height: image.height,
      // A dark logo on its own white background is not a light logo.
      light: lightPixels / seen > 0.3 && darkPixels / seen < 0.05 && seen < pixels.length / 4.1,
      colours: brandColours(colours, 3),
    };
  } catch {
    return null;
  }
}
