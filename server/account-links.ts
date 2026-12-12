import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { HttpError } from './validation';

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
