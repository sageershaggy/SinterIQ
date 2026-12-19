import { assertSenderAllowed } from './limits';
import { workspaceProductName } from './workspace-profile-schema';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, now, type DB, type Secrets } from './database';
import { assertAddress, assertMailHost, type Send, type SmtpConfig } from './email';
import { HttpError, emailAddress, text } from './validation';
import type { SystemEmailSettings } from '../shared/types';

interface Row {
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number | null;
  smtp_username: string | null;
  smtp_password: string | null;
  from_email: string | null;
  from_name: string | null;
  last_error: string | null;
}
const readRow = (db: DB) =>
  db.prepare('SELECT * FROM system_email WHERE id=1').get() as Row | undefined;

/** Shown in place of the transport's own message, which can carry addresses and credentials. */
const SEND_FAILED = 'The mail server rejected the message. Check the SMTP settings and try again.';

/** The system sender with its password decrypted, or null until host, sender and password are saved. */
export function getSystemEmail(db: DB, secrets: Secrets): SmtpConfig | null {
  const row = readRow(db);
  if (!row?.smtp_host || !row.from_email || !row.smtp_password) return null;
  return {
    project_id: 0,
    host: row.smtp_host,
    port: Number(row.smtp_port || 465),
    secure: Boolean(row.smtp_secure),
    username: row.smtp_username || '',
    from_name: row.from_name || '',
    from_email: row.from_email,
    reply_to: '',
    copy_to: '',
    signature: '',
    configured: true,
    has_password: true,
    password: secrets.decrypt(row.smtp_password),
  };
}

export function systemEmailSettings(db: DB): SystemEmailSettings {
  const row = readRow(db);
  return {
    host: row?.smtp_host || '',
    port: Number(row?.smtp_port || 465),
    secure: Boolean(row?.smtp_secure),
    username: row?.smtp_username || '',
    from_email: row?.from_email || '',
    from_name: row?.from_name || '',
    password_set: Boolean(row?.smtp_password),
    last_error: row?.last_error || '',
    configured: Boolean(row?.smtp_host && row.from_email && row.smtp_password),
  };
}

const setLastError = (db: DB, message: string) =>
  db.prepare('UPDATE system_email SET last_error=?,updated_at=? WHERE id=1').run(message, now());

/**
 * Sends one message from the system sender. Returns false, and keeps a short generic reason for
 * the settings screen, when it is not configured or the transport fails; a transport error is
 * never thrown or stored.
 */
export async function sendSystemEmail(
  db: DB,
  secrets: Secrets,
  deliver: Send,
  to: string,
  subject: string,
  body: string,
  html: string,
  beforeSend?: () => void,
): Promise<boolean> {
  let cancelled: unknown;
  try {
    // Inside the try: decrypting throws when the stored secret cannot be read.
    const config = getSystemEmail(db, secrets);
    if (!config) return false;
    await deliver(config, {
      to,
      subject,
      text: body,
      html,
      replyTo: config.from_email,
      beforeSend:
        beforeSend &&
        (() => {
          try {
            beforeSend();
          } catch (error) {
            cancelled = error;
            throw error;
          }
        }),
    });
    setLastError(db, '');
    return true;
  } catch (error) {
    // A local cancellation is not an SMTP fault. Never propagate a transport error.
    if (cancelled instanceof HttpError) throw cancelled;
    // The transport's HttpError carries a safe reason picked from the error code only.
    setLastError(db, error instanceof HttpError ? error.message : SEND_FAILED);
    return false;
  }
}

const settingsSchema = z
  .object({
    host: text(253).min(1),
    port: z.coerce
      .number()
      .refine((p) => p === 465 || p === 587, 'Use SMTP port 465 (TLS) or 587 (STARTTLS).'),
    username: text(200).default(''),
    password: text(400).default(''),
    from_email: emailAddress.min(1),
    from_name: text(120).default(''),
  })
  .strict();

export function installSystemEmail(
  app: Express,
  deps: { db: DB; secrets: Secrets; deliver: Send; limit?: RequestHandler },
) {
  const { db, secrets, deliver } = deps;
  const limit: RequestHandler[] = deps.limit ? [deps.limit] : [];
  app.get('/api/settings/system-email', adminOnly, (_req, res) => res.json(systemEmailSettings(db)));
  app.put('/api/settings/system-email', adminOnly, async (req, res) => {
    const input = settingsSchema.parse(req.body ?? {});
    const current = readRow(db);
    // Keeping the saved password while pointing at another host or account would hand the
    // credential to whatever was just typed in.
    if (
      current?.smtp_password &&
      !input.password &&
      (input.host.toLowerCase() !== (current.smtp_host || '').toLowerCase() ||
        input.username !== (current.smtp_username || ''))
    )
      throw new HttpError(400, 'Enter a new password when changing the host or account.');
    if (!current?.smtp_password && !input.password)
      throw new HttpError(400, 'Enter the mailbox password.');
    await assertMailHost(input.host, input.port);
    const fromEmail = assertAddress(input.from_email, 'The sender address');
    assertSenderAllowed(db,fromEmail);
    const fromName = input.from_name.replace(/[\r\n]+/g, ' ').trim();
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO system_email (id) VALUES (1)').run();
      db.prepare(
        `UPDATE system_email SET smtp_host=?,smtp_port=?,smtp_secure=?,smtp_username=?,
          from_email=?,from_name=?,last_error='',updated_at=? WHERE id=1`,
      ).run(
        input.host.toLowerCase(),
        input.port,
        input.port === 465 ? 1 : 0,
        input.username,
        fromEmail,
        fromName,
        now(),
      );
      if (input.password)
        db.prepare('UPDATE system_email SET smtp_password=? WHERE id=1').run(
          secrets.encrypt(input.password),
        );
      audit(db, null, req.user.name, 'settings.system_email_updated', 'System email updated.');
    })();
    res.json(systemEmailSettings(db));
  });
  app.post('/api/settings/system-email/test', adminOnly, ...limit, async (req, res) => {
    const { to } = z.object({ to: emailAddress.min(1) }).strict().parse(req.body ?? {});
    const address = assertAddress(to, 'The test address');
    if (!getSystemEmail(db, secrets))
      throw new HttpError(409, 'Save the system email with a password first.');
    const ok = await sendSystemEmail(
      db,
      secrets,
      deliver,
      address,
      workspaceProductName(db) + ' — system email test',
      'The system email is configured correctly.',
      '<p>The system email is configured correctly.</p>',
    );
    if (!ok) throw new HttpError(502, readRow(db)?.last_error || SEND_FAILED);
    audit(db, null, req.user.name, 'settings.system_email_tested', 'Test message sent.');
    res.json({ ok: true, sent_to: address });
  });
}
