const partBytes = 30 * 1024;
const partLines = 600;
export const defaultMaxInputBytes = 1024 * 1024;
export class TooLarge extends Error {}

type Part = { name: string; text: string };
export type Input = { manifest: string; parts: Part[] };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function fits(text: string) {
  return Buffer.byteLength(text) <= partBytes && text.split(/\r\n?|\n/).length <= partLines;
}

// Reserve room for the continuation before choosing a break. JS string iteration
// visits code points, so even a paragraph without whitespace can be split safely.
function splitText(base: string, text: string): Part[] {
  const parts: Part[] = [];
  while (text) {
    const name = base + '-' + (parts.length + 1) + '.md';
    const marker = '\n(continued in ' + base + '-' + (parts.length + 2) + '.md)';
    let bytes = 0,
      lines = 1,
      end = 0,
      paragraph = 0,
      sentence = 0;
    const limit = partBytes - Buffer.byteLength(marker);
    if (text.length <= partBytes && fits(text)) {
      parts.push({ name, text });
      break;
    }
    for (const char of text) {
      bytes += Buffer.byteLength(char);
      const newline = char === '\n' || (char === '\r' && text[end + 1] !== '\n');
      if (newline) lines++;
      if (bytes > limit || lines >= partLines) break;
      end += char.length;
      if (newline) paragraph = end;
      if (/[.!?。！？।]/u.test(char)) sentence = end;
    }
    if (text[end - 1] === '\r' && text[end] === '\n') end--;
    const cut = paragraph || sentence || end;
    parts.push({ name, text: text.slice(0, cut) + marker });
    text = text.slice(cut);
  }
  return parts;
}

// Shared with the IMT transport. The bridge receives these already named parts.
export function buildInput(fields: unknown, maxBytes = defaultMaxInputBytes): Input {
  const files: Part[] = [];
  const names = new Set<string>();
  function visit(value: unknown, key: string): unknown {
    if (typeof value === 'string' && (Buffer.byteLength(value) > 4096 || !fits(value))) {
      const stem =
        key
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '-')
          .slice(0, 40)
          .replace(/^[^a-z0-9]+/, '') || 'text';
      let base = stem;
      for (let n = 2; names.has(base); n++) base = stem + '-' + n;
      names.add(base);
      const chunks = splitText(base, value);
      files.push(...chunks);
      return { $file: chunks[0].name };
    }
    if (Array.isArray(value)) return value.map((v) => visit(v, key));
    if (record(value))
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k)]));
    return value;
  }
  const parts = [{ name: 'input.json', text: JSON.stringify(visit(fields, 'text')) }, ...files];
  return validateInput({ manifest: parts.map((p) => p.name).join('\n'), parts }, maxBytes);
}

export function validateInput(input: unknown, maxBytes: number): Input {
  if (
    !record(input) ||
    typeof input.manifest !== 'string' ||
    !Array.isArray(input.parts) ||
    !input.parts.length
  )
    throw Error('Invalid input');
  if (input.parts.length > 256) throw new TooLarge();
  const names = new Set<string>();
  let bytes = Buffer.byteLength(input.manifest);
  for (const part of input.parts) {
    if (!record(part) || typeof part.name !== 'string' || typeof part.text !== 'string')
      throw Error('Invalid part');
    const { name, text } = part;
    bytes += Buffer.byteLength(text);
    if (bytes > maxBytes) throw new TooLarge();
    if (/[\uD800-\uDFFF]/u.test(text)) throw Error('Invalid Unicode');
    if (!names.size) {
      if (name !== 'input.json') throw Error('Expected input.json');
      JSON.parse(text);
    } else {
      if (
        !/^[a-z0-9][a-z0-9_-]{0,79}\.md$/.test(name) ||
        name === 'instructions.md' ||
        name === 'manifest.md' ||
        names.has(name)
      )
        throw Error('Invalid filename');
      if (!fits(text)) throw new TooLarge();
    }
    names.add(name);
  }
  if (input.manifest !== [...names].join('\n')) throw Error('Invalid manifest');
  return { manifest: input.manifest, parts: input.parts };
}

export function schemaGuard(value: unknown): boolean {
  // Bound every container, including arrays and literal data under enum/const.
  function withinDepth(node: unknown, depth = 1): boolean {
    if (node === null || typeof node !== 'object') return true;
    return depth <= 12 && Object.values(node).every((v) => withinDepth(v, depth + 1));
  }

  // Property names and enum/const values are data. Only schema nodes take keywords.
  function walk(node: unknown): boolean {
    if (!record(node)) return false;
    return Object.entries(node).every(([key, v]) => {
      switch (key) {
        case 'properties':
          return record(v) && Object.values(v).every(walk);
        case 'items':
          return walk(v);
        case 'anyOf':
          return Array.isArray(v) && v.length > 0 && v.every(walk);
        case 'additionalProperties':
          return typeof v === 'boolean' || walk(v);
        case 'required':
          return Array.isArray(v) && v.every((x) => typeof x === 'string');
        case 'enum':
          return Array.isArray(v);
        case 'const':
          return true;
        case 'description':
          return typeof v === 'string';
        case 'type':
          return (
            typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
          );
        case 'minimum':
        case 'maximum':
        case 'minItems':
        case 'maxItems':
        case 'minLength':
        case 'maxLength':
          return typeof v === 'number' && Number.isFinite(v);
        default:
          return false;
      }
    });
  }
  try {
    return (
      record(value) &&
      withinDepth(value) &&
      Buffer.byteLength(JSON.stringify(value)) <= 32 * 1024 &&
      walk(value)
    );
  } catch {
    return false;
  }
}
