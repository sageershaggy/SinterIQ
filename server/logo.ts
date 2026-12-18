import type { RequestHandler, Response } from 'express';
import multer from 'multer';
import { detectFileType, imageSize } from './email-files';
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

export function readLogo(file: Express.Multer.File | undefined) {
  if (!file) throw new HttpError(400, 'Choose a logo.');
  const { buffer, originalname } = file;
  const type = detectFileType(originalname, buffer, true).contentType;
  const size = imageSize(buffer, type);
  if (!size?.width || !size.height || size.width > 1200)
    throw new HttpError(400, 'Choose a valid image up to 1,200 pixels wide.');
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
