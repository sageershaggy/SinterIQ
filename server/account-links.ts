import { workspaceProductName } from './workspace-profile-schema';
import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { z } from 'zod';
import { adminOnly, passwordHash } from './auth';
import { audit, hash, now, type DB, type Secrets } from './database';
import type { Send } from './email';
import { sendSystemEmail } from './system-email';
import { HttpError } from './validation';
import type { User } from '../shared/types';

const DOMAIN = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

/** Lower-cases, trims and validates a domain such as example.com. */
export function normalizeDomain(value: string): string {
  const domain = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!DOMAIN.test(domain)) throw new HttpError(400, 'Enter a domain like example.com.');
  return domain;
}

/** True when the text after the last "@" is exactly one of the allowed sign-up domains. */
export function emailDomainAllowed(db: DB, email: string): boolean {
  const at = String(email ?? '').lastIndexOf('@');
  if (at < 0) return false;
  const domain = email.slice(at + 1).trim().toLowerCase();
  if (!domain) return false;
  return Boolean(db.prepare('SELECT 1 FROM signup_domains WHERE domain=?').get(domain));
}

/**
 * Trims and lower-cases an address, or returns null unless it has exactly one "@", something on
 * both sides and no whitespace or control characters. The domain allow-list is checked separately.
 */
export function normalizeEmail(value: unknown): string | null {
  const email = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email)) return null;
  return z.string().email().max(254).safeParse(email).success ? email : null;
}

export type LinkPurpose = 'invite' | 'reset';
const LINK_LIFETIME: Record<LinkPurpose, number> = {
  invite: 72 * 60 * 60_000,
  reset: 60 * 60_000,
};
export const LINK_EXPIRED = 'This link has expired. Ask for a new one.';

/** Ends every link the account has not used yet: a newer link, password change or revoke. */
export function voidLinks(db: DB, accountId: number) {
  db.prepare('DELETE FROM account_tokens WHERE account_id=? AND used_at IS NULL').run(accountId);
}

/** Voids the account's open links and returns a new single-use token. Only its hash is stored. */
export function issueLink(db: DB, accountId: number, purpose: LinkPurpose): string {
  const token = crypto.randomBytes(32).toString('base64url');
  db.transaction(() => {
    voidLinks(db, accountId);
    db.prepare(
      'INSERT INTO account_tokens (token_hash,account_id,purpose,expires_at,created_at) VALUES (?,?,?,?,?)',
    ).run(hash(token), accountId, purpose, Date.now() + LINK_LIFETIME[purpose], now());
  })();
  return token;
}

/** The hash keeps the token out of server and proxy logs. */
export const linkUrl = (origin: string, token: string) => `${origin}/#set-password=${token}`;

/** The configured public origin, or outside production the address the request came in on. */
export function linkOrigin(configured: string, production: boolean, req: Request) {
  if (configured || production) return configured;
  return req.protocol + '://' + req.get('host');
}

export interface LinkContext {
  db: DB;
  secrets: Secrets;
  deliver: Send;
  origin: string;
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** Issues a link and emails it from the system sender. False when it could not be delivered. */
export async function sendAccountLink(
  ctx: LinkContext,
  account: { id: number; name: string; email: string },
  purpose: LinkPurpose,
): Promise<boolean> {
  const token = issueLink(ctx.db, account.id, purpose);
  const link = linkUrl(ctx.origin, token);
  const subject =
    (purpose === 'invite' ? 'Set your ' : 'Reset your ') + workspaceProductName(ctx.db) + ' password';
  const expiry = purpose === 'invite' ? '72 hours' : '60 minutes';
  const lead = [
    'Hello,',
    '',
    `Use this link to set your password and open ${workspaceProductName(ctx.db)}. It works once and expires in ${expiry}.`,
    '',
  ];
  const tail = ['', 'If you did not ask for this, ignore this email.'];
  const text = [...lead, link, ...tail].join('\n');
  const html = [
    ...lead.map(escapeHtml),
    `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`,
    ...tail.map(escapeHtml),
  ].join('<br />\n');
  let delivered = false;
  try {
    delivered = await sendSystemEmail(
      ctx.db,
      ctx.secrets,
      ctx.deliver,
      account.email,
      subject,
      text,
      html,
    );
  } finally {
    ctx.db
      .prepare('UPDATE account_tokens SET delivered=? WHERE token_hash=?')
      .run(delivered ? 1 : 0, hash(token));
  }
  return delivered;
}

interface TokenRow {
  account_id: number;
  expires_at: number;
  used_at: number | null;
  active: number;
  removed_at: string | null;
}
/** The account a token may still set a password for, or the uniform "expired" error. */
function liveLink(db: DB, tokenHash: string) {
  const row = db
    .prepare(
      `SELECT t.account_id,t.expires_at,t.used_at,a.active,a.removed_at FROM account_tokens t
        JOIN accounts a ON a.id=t.account_id WHERE t.token_hash=?`,
    )
    .get(tokenHash) as TokenRow | undefined;
  if (!row || row.used_at !== null || row.expires_at <= Date.now() || !row.active || row.removed_at)
    throw new HttpError(400, LINK_EXPIRED);
  return row.account_id;
}

/**
 * Sets the password a link was issued for. In one step it marks the token used, voids the
 * account's other links and ends all of its sessions.
 */
export async function redeemLink(db: DB, token: string, password: string): Promise<User> {
  const tokenHash = hash(token);
  liveLink(db, tokenHash);
  const encoded = await passwordHash(password);
  return db.transaction(() => {
    // Checked again: the token may have been used or voided while the password was hashing.
    const accountId = liveLink(db, tokenHash);
    db.prepare('UPDATE account_tokens SET used_at=? WHERE token_hash=?').run(Date.now(), tokenHash);
    voidLinks(db, accountId);
    db.prepare('UPDATE accounts SET password_hash=?,password_set=1 WHERE id=?').run(
      encoded,
      accountId,
    );
    db.prepare('DELETE FROM sessions WHERE account_id=?').run(accountId);
    const user = db
      .prepare('SELECT id,username,name,role FROM accounts WHERE id=?')
      .get(accountId) as User;
    audit(db, null, user.name, 'account.password_set', 'Password set from an emailed link.');
    return user;
  })();
}

interface DomainRow {
  domain: string;
  added_by: string;
  added_at: string;
}
const readDomain = (db: DB, domain: string) =>
  db.prepare('SELECT domain,added_by,added_at FROM signup_domains WHERE domain=?').get(domain) as
    | DomainRow
    | undefined;
const bodySchema = z.object({ domain: z.string() }).strict();

export function installSignupDomains(app: Express, deps: { db: DB }) {
  const { db } = deps;
  const existing = (raw: string) => {
    const row = readDomain(db, normalizeDomain(raw));
    if (!row) throw new HttpError(404, 'That domain is not in the list.');
    return row;
  };
  app.get('/api/settings/signup-domains', adminOnly, (_req, res) =>
    res.json(
      db.prepare('SELECT domain,added_by,added_at FROM signup_domains ORDER BY domain').all(),
    ),
  );
  app.post('/api/settings/signup-domains', adminOnly, (req, res) => {
    const domain = normalizeDomain(bodySchema.parse(req.body ?? {}).domain);
    if (readDomain(db, domain)) throw new HttpError(409, 'That domain is already allowed.');
    db.transaction(() => {
      db.prepare('INSERT INTO signup_domains (domain,added_by,added_at) VALUES (?,?,?)').run(
        domain,
        req.user.name,
        now(),
      );
      audit(db, null, req.user.name, 'signup_domain.added', `Sign-up domain ${domain} added.`);
    })();
    res.status(201).json(readDomain(db, domain));
  });
  app.put('/api/settings/signup-domains/:domain', adminOnly, (req, res) => {
    const current = existing(String(req.params.domain));
    const next = normalizeDomain(bodySchema.parse(req.body ?? {}).domain);
    if (next !== current.domain && readDomain(db, next))
      throw new HttpError(409, 'That domain is already allowed.');
    db.transaction(() => {
      db.prepare('UPDATE signup_domains SET domain=? WHERE domain=?').run(next, current.domain);
      audit(
        db,
        null,
        req.user.name,
        'signup_domain.changed',
        `Sign-up domain ${current.domain} changed to ${next}.`,
      );
    })();
    res.json(readDomain(db, next));
  });
  app.delete('/api/settings/signup-domains/:domain', adminOnly, (req, res) => {
    const current = existing(String(req.params.domain));
    db.transaction(() => {
      db.prepare('DELETE FROM signup_domains WHERE domain=?').run(current.domain);
      audit(db, null, req.user.name, 'signup_domain.removed', `Sign-up domain ${current.domain} removed.`);
    })();
    res.json({ ok: true });
  });
}
