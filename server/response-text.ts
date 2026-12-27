import { pipeline, Readable } from 'node:stream';
import type http from 'node:http';
import zlib from 'node:zlib';
import { HttpError } from './validation';

export const unreadablePage = 'The page could not be read as text.';

type Bytes = AsyncIterable<Buffer>;

async function* decode(source: Bytes, coding: string): AsyncGenerator<Buffer> {
  const rest = source[Symbol.asyncIterator]();
  const first = await rest.next();
  if (first.done) return;
  const [a, b] = first.value;
  // Some servers send "deflate" without its zlib header.
  const wrapped = (a & 15) === 8 && (b === undefined || (a * 256 + b) % 31 === 0);
  const decoder = /^(x-)?gzip$/.test(coding)
    ? zlib.createGunzip()
    : coding === 'br'
      ? zlib.createBrotliDecompress()
      : coding === 'deflate'
        ? wrapped
          ? zlib.createInflate()
          : zlib.createInflateRaw()
        : undefined;
  if (!decoder) throw new HttpError(422, unreadablePage);
  const input = Readable.from(
    (async function* () {
      yield first.value;
      yield* { [Symbol.asyncIterator]: () => rest };
    })(),
  );
  // pipeline hands an error on either side to whoever reads the decoder.
  pipeline(input, decoder, () => {});
  yield* decoder;
}

/** The body as the server meant it. The reader counts these bytes, so a small bomb cannot grow. */
export function decodedBody(res: http.IncomingMessage): Bytes {
  const codings = (res.headers['content-encoding'] ?? '')
    .toLowerCase()
    .split(',')
    .map((coding) => coding.trim())
    .filter((coding) => coding && coding !== 'identity');
  if (codings.length > 2) throw new HttpError(422, unreadablePage);
  return codings.reduceRight<Bytes>(decode, res);
}

/** A decompression fault, as opposed to a dropped connection or our own size limit. */
export const isDecodeError = (error: unknown) =>
  (error instanceof HttpError && error.message === unreadablePage) ||
  /^(Z_|ERR__ERROR_)/.test(String((error as { code?: unknown })?.code ?? ''));

function charsetOf(bytes: Buffer, contentType: string) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  const named = /charset\s*=\s*["']?([\w:.-]+)/i;
  const header = named.exec(contentType)?.[1];
  if (header) return header;
  if (!/html/i.test(contentType)) return 'utf-8';
  const head = bytes.toString('latin1', 0, 4096).replace(/<!--[\s\S]*?-->/g, '');
  for (const [meta] of head.matchAll(/<meta\b[^<>]*>/gi)) {
    const charset = named.exec(meta)?.[1];
    // The tag itself was readable byte by byte, so the page is not UTF-16.
    if (charset) return /^utf-?16/i.test(charset) ? 'utf-8' : charset;
  }
  return 'utf-8';
}

export function decodeText(bytes: Buffer, contentType: string) {
  try {
    return new TextDecoder(charsetOf(bytes, contentType)).decode(bytes);
  } catch {
    // A charset nobody knows.
    return bytes.toString('utf8');
  }
}

const fileMarks = ['%PDF-', 'PK\x03\x04', '\x1f\x8b', 'GIF8', '\x89PNG', '\xff\xd8\xff'];
export const isBinaryFile = (bytes: Buffer) => {
  const start = bytes.toString('latin1', 0, 8);
  return fileMarks.some((mark) => start.startsWith(mark));
};

/** Control characters and failed letters. A few are normal on an old page, many mean no text. */
export function isGarbled(text: string) {
  const sample = text.slice(0, 200_000);
  const count = (pattern: RegExp) => sample.match(pattern)?.length ?? 0;
  const control = count(/[\x00-\x08\x0e-\x1a\x1c-\x1f]/g);
  const failed = count(/\ufffd/g);
  return (control >= 4 && control > sample.length / 100) || (failed >= 8 && failed > sample.length / 10);
}
