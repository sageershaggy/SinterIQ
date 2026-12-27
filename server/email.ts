import { mailboxDesign } from './signature';
import { signatureHtml, type Signature } from '../shared/signature';
import { assertSenderAllowed, assertCanAdd } from './limits';
import dns from 'node:dns/promises';
import net from 'node:net';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { HttpError } from './validation';
import { isPublicIp } from './network';
import { now, type DB, type Secrets } from './database';
import { getDefaultBrand } from './brand-schema';
import type { EmailSettings, Lead } from '../shared/types';
import type { ProjectMailSettings } from '../shared/mailbox';
import { hasPostalAddress, missingPostalAddressWarning } from '../shared/mailbox-status';

export { hasPostalAddress, missingPostalAddressWarning };

/** Submission ports only. 25 is excluded: it is for server-to-server relay, not submission. */
const allowedPorts = [465, 587, 2525];

export interface SmtpConfig extends EmailSettings {
  signatureDesign?: Signature | null;
  mailbox_id?: number;
  brand_id?: number;
  password: string;
}
export interface MailboxSmtpConfig extends SmtpConfig {
  mailbox_id: number;
  brand_id: number;
}
interface MailboxTableRow {
  id: number;
  project_id: number;
  brand_id: number;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: number;
  smtp_username: string;
  smtp_password: string;
  from_name: string;
  from_email: string;
  reply_to: string;
  copy_to: string;
  signature: string;
}

/** Project-level email defaults kept on `project_mailboxes` (not per-mailbox). */
export function getProjectMailSettings(db: DB, projectId: number): ProjectMailSettings {
  const row = db
    .prepare('SELECT booking_link, outreach_proof FROM project_mailboxes WHERE project_id=?')
    .get(projectId) as { booking_link?: string; outreach_proof?: string } | undefined;
  return {
    booking_link: row?.booking_link || '',
    outreach_proof: row?.outreach_proof || '',
  };
}

/** Saves project-level email defaults (`booking_link`, `outreach_proof`) on `project_mailboxes`. */
export function saveProjectMailSettings(
  db: DB,
  projectId: number,
  values: ProjectMailSettings,
): ProjectMailSettings {
  db.prepare('INSERT OR IGNORE INTO project_mailboxes(project_id) VALUES(?)').run(projectId);
  db.prepare(
    'UPDATE project_mailboxes SET booking_link=?, outreach_proof=? WHERE project_id=?',
  ).run(values.booking_link, values.outreach_proof, projectId);
  return getProjectMailSettings(db, projectId);
}

/** Lowest-id mailbox row for a project, or null when the project has no mailboxes yet. */
export function primaryMailboxId(db: DB, projectId: number): number | null {
  const row = db
    .prepare('SELECT id FROM mailboxes WHERE project_id=? ORDER BY id ASC LIMIT 1')
    .get(projectId) as { id: number } | undefined;
  return row ? row.id : null;
}

/**
 * Ensures the project has a primary mailbox (#1, tagged with the default brand) for legacy
 * single-mailbox alias routes (`PUT /mailbox/email`, `PUT /mailbox/settings`).
 */
export function ensurePrimaryMailbox(db: DB, projectId: number, createdBy = 'Admin'): number {
  const existing = primaryMailboxId(db, projectId);
  if (existing !== null) return existing;
  assertCanAdd(db,'mailboxes');
  const def = getDefaultBrand(db);
  if (!def) throw new HttpError(409, 'Create an active brand before configuring a mailbox.');
  return Number(
    db
      .prepare(
        `INSERT INTO mailboxes (project_id, brand_id, owner_id, active, revision, created_at, created_by)
         VALUES (?, ?, NULL, 1, 0, ?, ?)`,
      )
      .run(projectId, def.id, now(), createdBy).lastInsertRowid,
  );
}

export function mailboxRowToSmtpConfig(
  db: DB,
  secrets: Secrets,
  row: MailboxTableRow,
): MailboxSmtpConfig {
  const projectDefaults = getProjectMailSettings(db, row.project_id);
  return {
    mailbox_id: row.id,
    brand_id: row.brand_id,
    project_id: row.project_id,
    host: row.smtp_host || '',
    port: Number(row.smtp_port || 587),
    secure: Boolean(row.smtp_secure),
    username: row.smtp_username || '',
    from_name: row.from_name || '',
    from_email: row.from_email || '',
    reply_to: row.reply_to || '',
    copy_to: row.copy_to || '',
    signature: row.signature || '',
    signatureDesign: mailboxDesign(db, row.project_id, row.id),
    booking_link: projectDefaults.booking_link,
    outreach_proof: projectDefaults.outreach_proof,
    configured: Boolean(row.smtp_host && row.from_email && row.smtp_password),
    has_password: Boolean(row.smtp_password),
    password: row.smtp_password ? secrets.decrypt(row.smtp_password) : '',
  };
}

/**
 * The sending half of one mailbox belonging to a project. Querying with `WHERE id=? AND project_id=?`
 * ensures a mailbox of another project answers 404.
 */
export function getMailboxConfig(
  db: DB,
  secrets: Secrets,
  projectId: number,
  mailboxId: number,
): MailboxSmtpConfig {
  const row = db
    .prepare(
      `SELECT id,project_id,brand_id,smtp_host,smtp_port,smtp_secure,smtp_username,smtp_password,
        from_name,from_email,reply_to,copy_to,signature
       FROM mailboxes WHERE id=? AND project_id=?`,
    )
    .get(mailboxId, projectId) as MailboxTableRow | undefined;
  if (!row) throw new HttpError(404, 'Mailbox not found.');
  return mailboxRowToSmtpConfig(db, secrets, row);
}

/**
 * The project's primary mailbox (lowest id), kept ONLY for the deprecated settings/test alias
 * routes and unit tests. No send path may call this; send paths resolve through `pickMailbox`.
 */
export function getEmailConfig(db: DB, secrets: Secrets, projectId: number): SmtpConfig {
  const primary = primaryMailboxId(db, projectId);
  if (primary !== null) return getMailboxConfig(db, secrets, projectId, primary);
  const projectDefaults = getProjectMailSettings(db, projectId);
  return {
    project_id: projectId,
    host: '',
    port: 587,
    secure: false,
    username: '',
    from_name: '',
    from_email: '',
    reply_to: '',
    copy_to: '',
    signature: '',
    booking_link: projectDefaults.booking_link,
    outreach_proof: projectDefaults.outreach_proof,
    configured: false,
    has_password: false,
    password: '',
  };
}

/**
 * Writes the sending half of the project's primary mailbox (#1, creating it with the default brand
 * if absent) and updates project-level defaults when supplied. A password of null clears it and
 * undefined keeps the stored one, so saving settings never round-trips the secret through the browser.
 */
export function saveEmailConfig(
  db: DB,
  projectId: number,
  values: {
    host: string;
    port: number;
    secure: boolean;
    username: string;
    from_name: string;
    from_email: string;
    reply_to: string;
    copy_to: string;
    signature: string;
    booking_link?: string;
    outreach_proof?: string;
    password?: string | null;
  },
  createdBy = 'Admin',
) {
  assertSenderAllowed(db,values.from_email);
  const mailboxId = ensurePrimaryMailbox(db, projectId, createdBy);
  if (values.from_email) {
    const dup = db
      .prepare(
        'SELECT 1 FROM mailboxes WHERE project_id=? AND id<>? AND lower(from_email)=lower(?)',
      )
      .get(projectId, mailboxId, values.from_email);
    if (dup)
      throw new HttpError(
        409,
        'A mailbox with this sender address already exists on this project.',
      );
  }
  db.prepare(
    `UPDATE mailboxes SET smtp_host=?,smtp_port=?,smtp_secure=?,smtp_username=?,
      signature_design=CASE WHEN signature=? THEN signature_design END,
      signature_logo=CASE WHEN signature=? THEN signature_logo END,
      from_name=?,from_email=?,reply_to=?,copy_to=?,signature=? WHERE id=? AND project_id=?`,
  ).run(
    values.host,
    values.port,
    values.secure ? 1 : 0,
    values.username,
    values.signature,
    values.signature,
    values.from_name,
    values.from_email,
    values.reply_to,
    values.copy_to,
    values.signature,
    mailboxId,
    projectId,
  );
  if (values.password !== undefined)
    db.prepare('UPDATE mailboxes SET smtp_password=? WHERE id=? AND project_id=?').run(
      values.password || '',
      mailboxId,
      projectId,
    );
  if (values.booking_link !== undefined || values.outreach_proof !== undefined) {
    const existingDefaults = getProjectMailSettings(db, projectId);
    saveProjectMailSettings(db, projectId, {
      booking_link: values.booking_link ?? existingDefaults.booking_link,
      outreach_proof: values.outreach_proof ?? existingDefaults.outreach_proof,
    });
  }
  return mailboxId;
}
export function publicEmailSettings(config: SmtpConfig): EmailSettings {
  const { password: _password, signatureDesign: _design, ...rest } = config;
  return hasPostalAddress(config.signature)
    ? rest
    : { ...rest, warning: missingPostalAddressWarning };
}

/**
 * A mail host is an outbound connection target, so it gets the same treatment as a
 * website fetch: public addresses only, on a submission port.
 */
export async function assertMailHost(host: string, port: number) {
  if (!allowedPorts.includes(port))
    throw new HttpError(400, 'Use SMTP submission port 587, 465 or 2525.');
  return resolveMailHost(host);
}
/** Shared public-network validation for TLS mail connections. */
export async function resolveMailHost(host: string) {
  const clean = host.trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(clean) || clean.length > 253 || clean.startsWith('-'))
    throw new HttpError(400, 'Enter a valid mail server hostname.');
  if (clean === 'localhost' || /\.(localhost|local|internal|test|invalid)$/.test(clean))
    throw new HttpError(400, 'The mail server must be a public host.');
  if (net.isIP(clean)) {
    if (!isPublicIp(clean)) throw new HttpError(400, 'The mail server must be a public host.');
    return { address: clean, servername: clean };
  }
  let records: Array<{ address: string }>;
  try {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    records = await Promise.race([
      dns.lookup(clean, { all: true }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('DNS timeout')), 5000);
      }),
    ]).finally(() => clearTimeout(timeout));
  } catch {
    throw new HttpError(400, 'That mail server hostname could not be resolved.');
  }
  if (!records.length || records.some((record) => !isPublicIp(record.address)))
    throw new HttpError(400, 'That mail server resolves to a private or reserved network.');
  return { address: records[0].address, servername: clean };
}

/** CR and LF in a header value are how header injection happens. */
function headerSafe(value: string, label: string) {
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (clean !== value.trim()) throw new HttpError(400, label + ' cannot contain line breaks.');
  return clean;
}
// Accept a single bare dot-atom mailbox. Address-list syntax can change the SMTP envelope.
const emailShape = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
export function assertAddress(value: string, label: string) {
  const clean = headerSafe(value, label);
  // An empty saved address is a missing one: say what to do instead of calling it invalid.
  if (!clean)
    throw new HttpError(
      400,
      label === 'Recipient'
        ? 'No email address is saved for this recipient. Add one on the company page, or choose a contact or the company email that has one.'
        : label + ' is missing.',
    );
  if (!emailShape.test(clean)) throw new HttpError(400, label + ' is not a valid email address.');
  return clean;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
/**
 * Renders the plain-text body into a simple, well-supported HTML email. Inline styles and
 * table-free markup only — email clients discard stylesheets. Every interpolated value is
 * escaped: the body is author-supplied, the lead fields are not trusted at all.
 */
export function renderEmail(options: {
  previewText?: string;
  body: string;
  fromName: string;
  fromEmail: string;
  signature: string;
  signatureDesign?: Signature | null;
  leadName: string;
  includeFooter?: boolean;
}) {
  const paragraphs = options.body
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(
      (block) =>
        '<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#25352e;">' +
        escapeHtml(block).replace(/\n/g, '<br />') +
        '</p>',
    )
    .join('');
  const signature = options.signatureDesign
    ? signatureHtml(options.signatureDesign)
    : options.signature.trim()
      ? '<div style="margin-top:24px;padding-top:16px;border-top:1px solid #e5e8e0;font-size:13px;line-height:1.6;color:#6b7566;">' +
        escapeHtml(options.signature).replace(/\n/g, '<br />') +
        '</div>'
      : '';
  // A named sender and a working opt-out are required for commercial mail in the EU and US.
  const footer =
    '<div style="margin-top:20px;font-size:11px;line-height:1.6;color:#8a9184;">' +
    escapeHtml(options.fromName || options.fromEmail) +
    ' &lt;' +
    escapeHtml(options.fromEmail) +
    '&gt;<br />I thought this might be useful to ' +
    escapeHtml(options.leadName) +
    '. Reply with “unsubscribe” and we will not contact you again.' +
    '</div>';
  return (
    '<!doctype html><html><body style="margin:0;padding:0;background:#f6f7f3;">' +
    '<div style="max-width:600px;margin:0 auto;padding:28px 24px;background:#ffffff;font-family:-apple-system,Segoe UI,Arial,sans-serif;">' +
    (options.previewText ? '<div style="display:none">' + escapeHtml(options.previewText) + '</div>' : '') +
    paragraphs +
    (options.includeFooter === false ? '<!--outreach-signature-->' : '') +
    signature +
    (options.includeFooter === false ? '<!--outreach-footer-->' : footer) +
    '</div></body></html>'
  );
}

/** A file sent with a message. With a cid it is an inline image the HTML refers to. */
export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  cid?: string;
}
/**
 * The receiving server refused the recipient outright (a 5xx reply to RCPT TO). Unlike a
 * dropped connection this is not ambiguous: the message was not accepted for that address,
 * so the caller may record a bounce. The SMTP reply text is never passed on.
 */
export class RecipientRejected extends HttpError {
  constructor(
    public recipient: string,
    public responseCode: number,
  ) {
    super(
      422,
      'The recipient’s mail server rejected this address permanently (SMTP ' +
        responseCode +
        '). It will not be emailed again.',
    );
  }
}
interface SmtpFailure {
  code?: string;
  command?: string;
  responseCode?: number;
  recipient?: string;
  rejectedErrors?: SmtpFailure[];
}
/** The permanent RCPT rejection for this address, if the transport reported one. */
function permanentRejection(failures: SmtpFailure[] | undefined, address: string) {
  const found = (failures || []).find(
    (failure) =>
      failure.command === 'RCPT TO' &&
      String(failure.recipient || '').toLowerCase() === address.toLowerCase() &&
      Number(failure.responseCode) >= 500 &&
      Number(failure.responseCode) < 600,
  );
  return found ? new RecipientRejected(address, Number(found.responseCode)) : null;
}

export type Send = (
  config: SmtpConfig,
  message: {
    to: string;
    subject: string;
    text: string;
    html: string;
    plainTextOnly?: boolean;
    replyTo: string;
    bcc?: string;
    unsubscribeUrl?: string;
    messageId?: string;
    inReplyTo?: string;
    attachments?: MailAttachment[];
    beforeSend?: () => void;
  },
) => Promise<void | { copyRefused: true }>;
export function mailOptions(config: SmtpConfig, message: Parameters<Send>[1]): SendMailOptions {
  return {
    from: { name: config.from_name || config.from_email, address: config.from_email },
    to: { name: '', address: assertAddress(message.to, 'Recipient') },
    bcc: message.bcc ? { name: '', address: assertAddress(message.bcc, 'Copy address') } : undefined,
    headers: message.unsubscribeUrl
      ? {
          'List-Unsubscribe': '<' + message.unsubscribeUrl + '>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }
      : undefined,
    replyTo: message.replyTo || config.reply_to || config.from_email,
    subject: message.subject,
    messageId: message.messageId,
    inReplyTo: message.inReplyTo,
    references: message.inReplyTo,
    text: message.text,
    html: message.plainTextOnly ? undefined : message.html,
    attachments: message.attachments?.map((file) => ({
      filename: file.filename.replace(/[\r\n]+/g, ' '),
      content: file.content,
      contentType: file.contentType,
      ...(file.cid ? { cid: file.cid, contentDisposition: 'inline' as const } : {}),
    })),
  };
}

export const sendMail: Send = async (config, message) => {
  const target = await assertMailHost(config.host, config.port);
  message.beforeSend?.();
  const transport = nodemailer.createTransport({
    host: target.address,
    tls: { servername: target.servername, rejectUnauthorized: true },
    port: config.port,
    secure: config.secure,
    auth: config.username ? { user: config.username, pass: config.password } : undefined,
    requireTLS: !config.secure,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    // Never let message content reach the filesystem or the network.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    const result = await transport.sendMail(mailOptions(config, message));
    const accepted = result.accepted.map((address) => String(address).toLowerCase());
    if (!accepted.includes(message.to.toLowerCase())) {
      const rejected = permanentRejection(
        (result as { rejectedErrors?: SmtpFailure[] }).rejectedErrors,
        message.to,
      );
      if (rejected) throw rejected;
      throw new Error('The recipient was not accepted.');
    }
    // The email is on its way. Calling it failed would make people send it again.
    if (message.bcc && !accepted.includes(message.bcc.toLowerCase())) {
      console.error('[mail] The copy address was refused.');
      return { copyRefused: true };
    }
  } catch (error) {
    if (error instanceof RecipientRejected) throw error;
    // Every recipient refused at RCPT TO: the transport says which, and with what reply code.
    const failure = error as SmtpFailure;
    const rejected =
      failure?.code === 'EENVELOPE'
        ? permanentRejection([failure, ...(failure.rejectedErrors || [])], message.to)
        : null;
    if (rejected) throw rejected;
    // Provider errors can carry credentials and full message content: only the code picks a message.
    throw new HttpError(502, smtpFailureMessage(failure));
  } finally {
    transport.close();
  }
};

const SMTP_REJECTED = 'The mail server rejected the message. Check the SMTP settings and try again.';

/** A safe, specific reason for a failed send, chosen only from the transport's error code. */
export function smtpFailureMessage(error: unknown): string {
  const failure = (error ?? {}) as { code?: string; responseCode?: number };
  const code = String(failure.code ?? '');
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID')
    return "The mail server's certificate does not match this SMTP host. Use the server name your email host gives for secure mail (for example server123.web-hosting.com).";
  if (/^(CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_(GET|VERIFY)_)/.test(code))
    return "The mail server's certificate could not be trusted. Ask your email host for the secure SMTP server name.";
  if (code === 'EAUTH' || failure.responseCode === 535)
    return 'The mail server refused the username or password.';
  if (code === 'EDNS' || code === 'ENOTFOUND')
    return 'The SMTP host could not be found. Check the host name.';
  if (['ETIMEDOUT', 'ECONNECTION', 'ECONNREFUSED', 'ESOCKET', 'ECONNRESET'].includes(code))
    return 'Could not connect to the mail server. Check the host and port (465 for TLS, 587 for STARTTLS).';
  return SMTP_REJECTED;
}

/** A first draft built from the approved qualification and verified evidence, for the researcher to edit. */
export function draftFor(
  lead: Lead,
  whyQualified: string,
  callScript: string,
  extra?: {
    bestService?: string;
    siteHealthIssue?: string;
    signalQuote?: string;
    bookingLink?: string;
    first?: boolean;
    /** Who the draft greets. It belongs to the chosen address, not always to the main contact. */
    greeting?: string;
  },
) {
  const greeting =
    extra?.greeting ??
    (lead.contact_name ? 'Hello ' + lead.contact_name.split(' ')[0] : 'Hello');
  const reason = whyQualified.trim() || callScript.trim();
  const signalQuote = extra?.signalQuote?.trim() || '';
  const siteHealthIssue = extra?.siteHealthIssue?.trim() || '';
  const bestService = extra?.bestService?.trim() || '';
  const bookingLink = extra?.first ? '' : extra?.bookingLink?.trim() || '';

  const paragraphs: string[] = [];
  if (signalQuote) {
    paragraphs.push(
      'I noticed a recent note from ' +
        lead.name +
        ': "' +
        signalQuote +
        '"' +
        (reason ? ' ' + reason : ''),
    );
  } else if (reason) {
    paragraphs.push('I was reading about ' + lead.name + '. ' + reason);
  } else {
    paragraphs.push('I was reading about ' + lead.name + ' and wanted to get in touch.');
  }

  if (siteHealthIssue) {
    paragraphs.push(
      'While reviewing ' +
        lead.name +
        '’s website, I also noticed: ' +
        siteHealthIssue +
        (bestService ? ' This is an area where our ' + bestService + ' work can help.' : ''),
    );
  } else if (bestService) {
    paragraphs.push(
      'Based on what ' +
        lead.name +
        ' focuses on, our ' +
        bestService +
        ' support could be a practical fit.',
    );
  }

  paragraphs.push(
    bookingLink
      ? 'Would it make sense to have a short conversation? You can pick a time here: ' +
          bookingLink +
          ', or simply reply to this email.'
      : 'Would it make sense to have a short conversation about whether there is a fit? Happy to keep it brief.',
  );

  return {
    subject: bestService
      ? lead.name + ' — a quick note on ' + bestService
      : lead.name + ' — a quick question about working together',
    body: greeting + ',\n\n' + paragraphs.join('\n\n') + '\n\nBest regards',
  };
}
