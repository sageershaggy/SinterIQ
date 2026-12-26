import { isFirstEmail } from './first-email-guards';
import type { SmtpConfig, MailAttachment } from './email';
import { readLogo } from './logo';
import { signatureText, signatureHtml, type Signature } from '../shared/signature';
import { HttpError } from './validation';
import type { DB } from './database';

export interface SignatureRow {
  signature_design: string | null;
  signature_logo: Buffer | null;
}

export function designFromRow(row: SignatureRow): Signature | null {
  if (!row.signature_design) return null;
  const design = JSON.parse(row.signature_design);
  return {
    ...design,
    logo: row.signature_logo ? design.logo + row.signature_logo.toString('base64') : '',
  };
}

export function mailboxDesign(db: DB, projectId: number, id: number) {
  const row = db
    .prepare('SELECT signature_design,signature_logo FROM mailboxes WHERE project_id=? AND id=?')
    .get(projectId, id) as SignatureRow | undefined;
  return row ? designFromRow(row) : null;
}

// The image travels with the settings so a failed revision check cannot change a live signature.
export function saveDesign(db: DB, projectId: number, id: number, design: Signature | null) {
  let buffer: Buffer | null = null;
  let prefix = '';
  if (design?.logo) {
    prefix = design.logo.slice(0, design.logo.indexOf(',') + 1);
    buffer = Buffer.from(design.logo.slice(prefix.length), 'base64');
    if (buffer.length > 200 * 1024) throw new HttpError(413, 'Choose a PNG or JPEG up to 200 KB.');
    const type = prefix.includes('png') ? 'png' : 'jpg';
    readLogo({ buffer, originalname: 'logo.' + type });
  }
  db.prepare(
    'UPDATE mailboxes SET signature_design=?,signature_logo=? WHERE project_id=? AND id=?',
  ).run(design ? JSON.stringify({ ...design, logo: prefix }) : null, buffer, projectId, id);
}

export function messageSignature(db: DB, project: number, lead: number, config: SmtpConfig, short?: boolean) {
  const { signature, signatureDesign } = config;
  // Even when a project allows formatting, first mail cannot carry a logo attachment.
  if (signatureDesign && (short ?? isFirstEmail(db, project, lead)))
    return { signature: signatureText(signatureDesign, true), signatureDesign: null };
  return { signature, signatureDesign };
}

// Previews use a self-contained data URL. Mail clients receive a related MIME part.
export function embedSignatureLogo(
  html: string,
  design?: Signature | null,
  attachments: MailAttachment[] = [],
) {
  if (design?.logo && html.includes(design.logo)) {
    const cid = 'signature-logo@innovista';
    const png = design.logo.startsWith('data:image/png;');
    html = html.replace(design.logo, 'cid:' + cid);
    attachments.push({
      cid,
      filename: png ? 'logo.png' : 'logo.jpg',
      contentType: png ? 'image/png' : 'image/jpeg',
      content: Buffer.from(design.logo.split(',')[1], 'base64'),
    });
  }
  return { html, attachments: attachments.length ? attachments : undefined };
}

export function mailboxTestBody(config: SmtpConfig, projectName: string) {
  const text =
    'The mailbox for ' +
    projectName +
    ' is configured correctly.' +
    (config.signature ? '\n\n' + config.signature : '');
  const html =
    '<p>This project mailbox is configured correctly.</p>' +
    (config.signatureDesign
      ? signatureHtml(config.signatureDesign)
      : config.signature
        ? '<pre>' +
          config.signature
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;') +
          '</pre>'
        : '');
  return { text, ...embedSignatureLogo(html, config.signatureDesign) };
}
