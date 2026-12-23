import { crc32 } from 'node:zlib';
import type { RequestHandler, Response } from 'express';
import multer from 'multer';
import { detectFileType } from './email-files';
import { HttpError } from './validation';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fields: 0, fileSize: 200 * 1024 },
}).single('logo');

export const uploadLogo: RequestHandler = (req, res, next) =>
  upload(req, res, (error) => {
    if (error)
      return next(
        new HttpError(
          error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
          'Choose one PNG or JPEG up to 200 KB.',
        ),
      );
    next();
  });

// detectFileType checks the signatures. Walk only the bounded upload, without expanding pixels.
const pngDepths: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

export function validPng(data: Buffer, maxWidth = 1200) {
  let hasImageData = false;
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end))
      return false;
    const chunk = data.toString('latin1', offset + 4, offset + 8);
    if (offset === 8) {
      if (chunk !== 'IHDR' || length !== 13) return false;
      const width = data.readUInt32BE(16);
      const height = data.readUInt32BE(20);
      if (!width || width > maxWidth || !height || height > 0x7fffffff) return false;
      const [depth, colour, compression, filter, interlace] = data.subarray(24, 29);
      if (!pngDepths[colour]?.includes(depth) || compression || filter || interlace > 1)
        return false;
    } else if (chunk === 'IHDR') return false;
    if (chunk === 'IDAT' && length > 0) hasImageData = true;
    if (chunk === 'IEND') return length === 0 && hasImageData;
    offset = end + 4;
  }
  return false;
}

function validJpeg(data: Buffer) {
  let components = 0;
  let hasScan = false;
  for (let offset = 2; offset + 2 <= data.length;) {
    if (data[offset++] !== 0xff) return false;
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    // EOI ends the image. Ignore padding, but never mistake bytes inside a segment for EOI.
    if (marker === 0xd9) return hasScan;
    if (offset + 2 > data.length) return false;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length) return false;
    // SOF has eight fixed bytes (including length), then three per component.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (components || length < 11) return false;
      const precision = data[offset + 2];
      if (precision < 2 || precision > 16 || (marker === 0xc0 && precision !== 8)) return false;
      components = data[offset + 7];
      const height = data.readUInt16BE(offset + 3);
      const width = data.readUInt16BE(offset + 5);
      if (length !== 8 + 3 * components || !height || !width || width > 1200) return false;
      for (let i = offset + 9; i < offset + length; i += 3) {
        const horizontal = data[i] >> 4;
        const vertical = data[i] & 15;
        if (!horizontal || horizontal > 4 || !vertical || vertical > 4) return false;
      }
    }
    const end = offset + length;
    if (marker === 0xda) {
      const count = data[offset + 2];
      if (!count || count > components || length !== 6 + 2 * count) return false;
      // Skip stuffed FF bytes and restart markers. Progressive JPEGs have multiple scans.
      offset = end;
      while (offset < data.length) {
        if (data[offset] !== 0xff) {
          offset++;
          continue;
        }
        const next = data[offset + 1];
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        offset += 2;
      }
      if (offset === end) return false;
      hasScan = true;
    } else offset = end;
  }
  return false;
}

export function readLogo(file: Pick<Express.Multer.File, 'buffer' | 'originalname'> | undefined) {
  if (!file) throw new HttpError(400, 'Choose a logo.');
  const { buffer, originalname } = file;
  const type = detectFileType(originalname, buffer, true).contentType;
  const valid = type === 'image/png' ? validPng(buffer) : validJpeg(buffer);
  if (!valid) throw new HttpError(400, 'Choose a valid image up to 1,200 pixels wide.');
  return { buffer, type };
}

export type LogoRow = { logo: Buffer; logo_type: string };

export function sendLogo(res: Response, row: LogoRow | undefined) {
  if (!row) throw new HttpError(404, 'No logo saved.');
  res
    .set({
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    })
    .type(row.logo_type)
    .send(row.logo);
}
