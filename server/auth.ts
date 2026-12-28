import { guideMode } from './guides';
import { workspaceTheme } from './workspace-profile-schema';
import { assertCanAdd } from './limits';
import crypto from 'node:crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  emailDomainAllowed,
  issueLink,
  linkOrigin,
  linkUrl,
  normalizeEmail,
  redeemLink,
  sendAccountLink,
  voidLinks,
  type LinkContext,
} from './account-links';
import { audit, hash, now, runWithAuditActor, type DB, type Secrets } from './database';
import type { Send } from './email';
import { getSystemEmail } from './system-email';
import { credentialsSchema, HttpError, requiredText } from './validation';
import { roles, type Role } from '../shared/roles';
import type { AccountStatus, User } from '../shared/types';
import {
  isViewAsAllowedWrite,
  VIEW_AS_READ_ONLY_ERROR,
  viewAsAuditLabel,
  type ViewAsTarget,
} from '../shared/view-as';

export interface ViewAsSession {
  id: number;
  name: string;
  role: Role;
}

declare global {
  namespace Express {
    interface Request {
      user: User;
      csrfToken: string;
      sessionHash: string;
      viewAs: ViewAsSession | null;
    }
  }
}
function derivePasswordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}
const COOKIE = 'innovista_session';
/** A session lasts a working day, or 30 days when "Keep me signed in" was ticked. */
export const SESSION_LIFETIME = 12 * 60 * 60_000;
export const REMEMBERED_SESSION_LIFETIME = 30 * 24 * 60 * 60_000;
/**
 * Older clients still send the retired Administrator/Guest `portal`. It is accepted and ignored:
 * the stored role is the access boundary.
 */
export const signInPortals = ['admin', 'guest'] as const;
export async function passwordHash(password: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await derivePasswordKey(password, salt);
  return 'scrypt:v1:' + salt + ':' + key.toString('hex');
}
/** 144 bits of entropy: the only kind of password this workspace hands out, and only once. */
export function generatedPassword() {
  return crypto.randomBytes(18).toString('base64url');
}
/**
 * One reset path for the administrator route and the shell recovery script alike, so either way
 * the new password is hashed the same way, every session of that account is gone before the
 * password is handed over, and the reset is on the record. The plaintext is returned for a single
 * response and is never logged, audited or stored anywhere but the hash.
 */
export async function resetAccountPassword(
  db: DB,
  account: { id: number; name: string },
  actor: string,
) {
  const password = generatedPassword();
  const encoded = await passwordHash(password);
  db.transaction(() => {
    db.prepare('UPDATE accounts SET password_hash=? WHERE id=?').run(encoded, account.id);
    db.prepare('DELETE FROM sessions WHERE account_id=?').run(account.id);
    voidLinks(db, account.id);
    audit(
      db,
      null,
      actor,
      'account.password_reset',
      'New password issued for ' + account.name + '. Existing sessions were revoked.',
    );
  })();
  return password;
}
export async function createInitialAdministrator(db: DB, value: unknown): Promise<User> {
  const ensureEmpty = () => {
    if (db.prepare('SELECT 1 FROM accounts LIMIT 1').get())
      throw new HttpError(
        409,
        'Administrator setup is already complete. Existing accounts are unchanged.',
      );
  };
  ensureEmpty();
  const input = credentialsSchema.parse(value);
  const encoded = await passwordHash(input.password);
  return db.transaction(() => {
    ensureEmpty();
    assertCanAdd(db,'seats');
    const id = Number(
      db
        .prepare(
          'INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES (?,?,?,?,?)',
        )
        .run(input.username, input.name, encoded, 'admin', now()).lastInsertRowid,
    );
    audit(db, null, input.name, 'account.setup', 'Initial administrator created.');
    return { id, username: input.username, name: input.name, role: 'admin' as const };
  })();
}
async function passwordMatches(password: string, stored: string) {
  const [, version, salt, expected] = stored.split(':');
  if (version !== 'v1' || !salt || !expected) return false;
  const key = await derivePasswordKey(password, salt);
  const buffer = Buffer.from(expected, 'hex');
  return key.length === buffer.length && crypto.timingSafeEqual(key, buffer);
}
function cookieToken(req: Request) {
  const cookie = req.headers.cookie
    ?.split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(COOKIE + '='));
  return cookie?.slice(COOKIE.length + 1) || '';
}
function publicUser(row: User): User {
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}
const sessionExpired = 'Your session has expired. Please sign in again.';
function readSession(db: DB, tokenHash: string) {
  return db
    .prepare(
      `SELECT a.id,a.username,a.name,a.role,a.last_seen_at,
              s.csrf_token,s.view_as_account_id,
              v.id AS v_id,v.name AS v_name,v.role AS v_role,
              v.active AS v_active,v.removed_at AS v_removed_at,v.password_set AS v_password_set
       FROM sessions s
       JOIN accounts a ON a.id=s.account_id
       LEFT JOIN accounts v ON v.id=s.view_as_account_id
       WHERE s.token_hash=? AND s.expires_at>? AND a.active=1 AND a.removed_at IS NULL`,
    )
    .get(tokenHash, Date.now()) as
    | (User & {
        last_seen_at: string | null;
        csrf_token: string;
        view_as_account_id: number | null;
        v_id: number | null;
        v_name: string | null;
        v_role: Role | null;
        v_active: number | null;
        v_removed_at: string | null;
        v_password_set: number | null;
      })
    | undefined;
}
export function requireAdmin(user: User) {
  if (user.role !== 'admin') throw new HttpError(403, 'Administrator access required.');
}
export function adminOnly(req: Request, _res: Response, next: NextFunction) {
  requireAdmin(req.user);
  next();
}
/** Call inside the write transaction when work can outlast the request guards. */
export function recheckWrite(db: DB, req: Request) {
  const row = readSession(db, req.sessionHash);
  if (!row || row.id !== req.user.id) throw new HttpError(401, sessionExpired);
  if (row.view_as_account_id !== null) throw new HttpError(403, VIEW_AS_READ_ONLY_ERROR);
  return publicUser(row);
}
export function recheckAdminWrite(db: DB, req: Request) {
  const user = recheckWrite(db, req);
  requireAdmin(user);
  return user;
}
const LAST_SEEN_WINDOW = 5 * 60_000;
function accountStatus(row: {
  removed_at: string | null;
  active: number;
  password_set: number;
}): AccountStatus {
  if (row.removed_at) return 'removed';
  if (!row.active) return 'revoked';
  if (!row.password_set) return 'invited';
  return 'active';
}

function activeAdminCount(db: DB) {
  const { n } = db
    .prepare(
      "SELECT COUNT(*) AS n FROM accounts WHERE role='admin' AND active=1 AND removed_at IS NULL AND password_set=1",
    )
    .get() as { n: number };
  return n;
}

/**
 * Refuses any change that would leave the workspace without an active, non-removed administrator.
 * Applies regardless of who is acting; self-demote, self-revoke and self-remove are also refused.
 */
export function lastAdminGuard(db: DB, targetId: number) {
  const target = db
    .prepare('SELECT role,active,removed_at,password_set FROM accounts WHERE id=?')
    .get(targetId) as
    | { role: string; active: number; removed_at: string | null; password_set: number }
    | undefined;
  if (
    !target ||
    target.role !== 'admin' ||
    !target.active ||
    target.removed_at ||
    !target.password_set
  )
    return;
  if (activeAdminCount(db) <= 1) throw new HttpError(400, 'Keep at least one active administrator.');
}
/**
 * A calling assignment never outlives the access it was granted under. Only an account that can
 * reach a project may be given one, so when that access goes away the lead returns to the pool
 * instead of waiting in the queue of someone who can no longer open it. A null projectIds means
 * every project, for an account that has just lost the workspace altogether. Past calls are
 * history: releasing an assignment never touches the call log.
 */
function releaseAssignments(
  db: DB,
  account: { id: number; name: string },
  projectIds: number[] | null,
  actor: string,
) {
  if (projectIds && !projectIds.length) return 0;
  const scope = projectIds
    ? ' AND project_id IN (' + projectIds.map(() => '?').join(',') + ')'
    : '';
  const stamp = now();
  const released = db
    .prepare(
      'UPDATE leads SET assigned_to=NULL,assigned_at=NULL,updated_at=? WHERE assigned_to=?' + scope,
    )
    .run(stamp, account.id, ...(projectIds || [])).changes;
  if (released)
    audit(
      db,
      null,
      actor,
      'leads.assignments_released',
      account.name + ': ' + released + ' lead(s) returned to the calling pool.',
    );
  const salesReleased = db
    .prepare('UPDATE sales_handoffs SET owner_id=NULL,updated_at=? WHERE owner_id=?' + scope)
    .run(stamp, account.id, ...(projectIds || [])).changes;
  const callsCancelled = db
    .prepare(
      "UPDATE sales_calls SET status='CANCELLED',closed_at=? WHERE caller_id=? AND status='SCHEDULED'" +
        scope,
    )
    .run(stamp, account.id, ...(projectIds || [])).changes;
  if (salesReleased || callsCancelled)
    audit(
      db,
      null,
      actor,
      'sales.assignments_released',
      `${account.name}: ${salesReleased} sales lead(s) returned to New, ${callsCancelled} booked call(s) cancelled.`,
    );
  return released + salesReleased;
}
export function installAuth(
  app: Express,
  db: DB,
  production: boolean,
  mail: { secrets: Secrets; deliver: Send; origin: string },
) {
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: production,
    path: '/',
  };
  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Too many sign-in attempts. Please retry in 15 minutes.',
    },
  });
  // Password changes are authenticated, so they are budgeted per account rather than
  // sharing the address-based sign-in budget with every colleague behind the same address.
  const passwordLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 15,
    keyGenerator: (req: Request) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Too many password change attempts. Please retry in 15 minutes.',
    },
  });
  // Issuing a login is an authentication path too, so it gets the same budget, per administrator
  // rather than per address: one administrator resetting accounts must not spend a colleague's.
  const resetLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 15,
    keyGenerator: (req: Request) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Too many password resets. Please retry in 15 minutes.',
    },
  });
  const createSession = (res: Response, user: User, remember = false) => {
    const token = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(32).toString('hex');
    const lifetime = remember ? REMEMBERED_SESSION_LIFETIME : SESSION_LIFETIME;
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    db.prepare(
      'INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)',
    ).run(hash(token), user.id, csrfToken, Date.now() + lifetime);
    db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES ('last_sign_in_at',?)").run(now());
    res.cookie(COOKIE, token, { ...cookieOptions, maxAge: lifetime });
    return {
      user: publicUser(user),
      workspace_theme: workspaceTheme(db),
      guide_mode: guideMode(db, mail.origin),
      csrf_token: csrfToken,
      setup_required: false,
      view_as: null as ViewAsTarget | null,
    };
  };
  const memberProjectIds = (accountId: number) =>
    (
      db
        .prepare('SELECT project_id FROM project_members WHERE account_id=? ORDER BY project_id')
        .all(accountId) as Array<{ project_id: number }>
    ).map((row) => row.project_id);
  const viewAsPayload = (target: ViewAsSession | null): ViewAsTarget | null =>
    target
      ? {
          id: target.id,
          name: target.name,
          role: target.role,
          project_ids: memberProjectIds(target.id),
        }
      : null;
  app.use('/api', (req, _res, next) => {
    req.viewAs = null;
    const token = cookieToken(req);
    if (/^[a-f0-9]{64}$/.test(token)) {
      const tokenHash = hash(token);
      const row = readSession(db, tokenHash);
      if (row) {
        req.user = publicUser(row);
        req.csrfToken = row.csrf_token;
        req.sessionHash = tokenHash;
        const seen = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
        if (!Number.isFinite(seen) || Date.now() - seen > LAST_SEEN_WINDOW)
          db.prepare('UPDATE accounts SET last_seen_at=? WHERE id=?').run(now(), row.id);
        if (row.view_as_account_id !== null) {
          const viewedLabel =
            row.v_name && row.v_role
              ? viewAsAuditLabel({ name: row.v_name, role: row.v_role })
              : `Account #${row.view_as_account_id}`;
          const targetAlive =
            row.v_id !== null &&
            Boolean(row.v_active) &&
            row.v_removed_at === null &&
            Boolean(row.v_password_set);
          const targetAllowed = targetAlive && row.v_role !== 'admin' && row.v_id !== row.id;
          let autoEndReason: string | null = null;
          if (row.role !== 'admin') autoEndReason = 'role changed';
          else if (!targetAlive) autoEndReason = 'account removed';
          else if (!targetAllowed) autoEndReason = 'role changed';

          if (autoEndReason) {
            const cleared = db
              .prepare(
                'UPDATE sessions SET view_as_account_id=NULL, view_as_started_at=NULL WHERE token_hash=? AND view_as_account_id=?',
              )
              .run(tokenHash, row.view_as_account_id).changes;
            if (cleared) {
              audit(
                db,
                null,
                row.name,
                'view_as.ended',
                `Stopped viewing as ${viewedLabel} (${autoEndReason})`,
              );
            }
          } else {
            req.viewAs = { id: row.v_id!, name: row.v_name!, role: row.v_role! };
          }
        }
      }
    }
    next();
  });
  app.get('/api/auth/me', (req, res) =>
    res.json({
      user: req.user || null,
      ...(req.user ? { workspace_theme: workspaceTheme(db) } : {}),
      guide_mode: req.user ? guideMode(db, mail.origin) : 'off',
      csrf_token: req.csrfToken || '',
      setup_required: !db.prepare('SELECT 1 FROM accounts LIMIT 1').get(),
      view_as: viewAsPayload(req.viewAs),
    }),
  );
  app.post('/api/auth/setup', limiter, async (req, res) => {
    if (db.prepare('SELECT 1 FROM accounts LIMIT 1').get())
      throw new HttpError(409, 'Workspace setup is already complete.');
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
      req.socket.remoteAddress || '',
    );
    // A token still shaped like the one in .env.production.example is published in this
    // repository, so honouring it would let anyone who reaches the sign-in page create the
    // first administrator. Treat it as unset and refuse setup rather than open the door.
    const supplied = (process.env.INNOVISTA_SETUP_TOKEN || '').trim();
    const configured =
      supplied && !/^__.*__$/.test(supplied) && supplied.length >= 24 ? supplied : undefined;
    const token = typeof req.body.setup_token === 'string' ? req.body.setup_token : '';
    if (
      (production || !loopback || configured) &&
      (!configured ||
        !crypto.timingSafeEqual(
          crypto.createHash('sha256').update(token).digest(),
          crypto.createHash('sha256').update(configured).digest(),
        ))
    ) {
      throw new HttpError(
        403,
        'Enter the setup token configured by the server administrator. Local setup is available on the server computer.',
      );
    }
    const user = await createInitialAdministrator(db, req.body);
    res.status(201).json(createSession(res, user));
  });
  const dummyHash =
    'scrypt:v1:' +
    crypto.randomBytes(16).toString('hex') +
    ':' +
    crypto.randomBytes(64).toString('hex');
  app.post('/api/auth/login', limiter, async (req, res) => {
    const rawTypedUsername = typeof req.body?.username === 'string' ? req.body.username : '';
    const input = z
      .object({
        username: z.string().trim().toLowerCase().max(120),
        password: z.string().max(128),
        // Retired: accepted so stale clients keep working, never consulted.
        portal: z.enum(signInPortals).optional(),
        remember: z.boolean().default(false),
      })
      .parse(req.body);
    const typedUsername = rawTypedUsername.replace(/\p{Cc}+/gu, ' ').trim().slice(0, 64);
    const rawIp = req.ip || req.socket.remoteAddress || '';
    const ipHash = rawIp ? hash(rawIp).slice(0, 16) : '';
    const user = db
      .prepare(
        'SELECT * FROM accounts WHERE (username=? OR email=?) AND active=1 AND removed_at IS NULL AND password_set=1',
      )
      .get(input.username, input.username) as (User & { password_hash: string }) | undefined;
    const matches = await passwordMatches(input.password, user?.password_hash || dummyHash);
    if (!user || !matches) {
      const known =
        user ??
        (db
          .prepare('SELECT id FROM accounts WHERE username=? OR email=?')
          .get(input.username, input.username) as { id: number } | undefined);
      db.prepare(
        "INSERT INTO auth_events (event, account_id, username_typed, ip_hash, created_at) VALUES ('sign_in_failed', ?, ?, ?, ?)",
      ).run(known?.id ?? null, typedUsername, ipHash, now());
      throw new HttpError(401, 'Invalid username or password.');
    }
    db.prepare(
      "INSERT INTO auth_events (event, account_id, username_typed, ip_hash, created_at) VALUES ('sign_in', ?, ?, ?, ?)",
    ).run(user.id, typedUsername, ipHash, now());
    res.json(createSession(res, user, input.remember));
  });
  const linkContext = (req: Request): LinkContext => ({
    db,
    ...mail,
    origin: linkOrigin(mail.origin, production, req),
  });
  interface LinkAccount {
    id: number;
    name: string;
    email: string;
    active: number;
    removed_at: string | null;
    password_set: number;
  }
  const accountByEmail = (email: string) =>
    db
      .prepare('SELECT id,name,email,active,removed_at,password_set FROM accounts WHERE email=?')
      .get(email) as LinkAccount | undefined;
  /** An active account with an email gets a link; an invited one gets its invite again. */
  const linkFor = (account: LinkAccount | undefined) =>
    account && account.active && !account.removed_at
      ? { account, purpose: account.password_set ? ('reset' as const) : ('invite' as const) }
      : null;
  // Signup and forgot answer the same whatever the address, so they cannot reveal which
  // accounts exist. Mail goes out after the answer, so its timing reveals nothing either.
  const accepted = { ok: true };
  app.post('/api/auth/signup', limiter, async (req, res) => {
    const input = z.object({ name: requiredText(120), email: z.string().max(320) }).parse(req.body);
    // Hashed on every path, so a new account takes no longer to answer than an existing one.
    const unusable = await passwordHash(crypto.randomBytes(32).toString('hex'));
    const email = normalizeEmail(input.email);
    const send = db.transaction(() => {
      if (!email) return null;
      const existing = accountByEmail(email);
      if (existing) return linkFor(existing);
      // An address that is already someone's username is never given a second account.
      if (db.prepare('SELECT 1 FROM accounts WHERE username=?').get(email)) return null;
      if (!emailDomainAllowed(db, email)) return null;
      // A first public account would block initial administrator setup. Check readiness
      // only for new accounts so existing invitations and password resets keep working.
      if (!activeAdminCount(db)) return null;
      try {
        if (!getSystemEmail(db, mail.secrets)) return null;
      } catch {
        // Unreadable credentials cannot deliver a link. Keep the public response uniform.
        return null;
      }
      // Preserve the same public response for every address at capacity.
      try { assertCanAdd(db, 'seats'); } catch (error) {
        if (error instanceof HttpError) return null;
        throw error;
      }
      const name = input.name.replace(/\p{Cc}+/gu, ' ').trim();
      db.prepare(
        `INSERT INTO accounts (username,name,email,password_hash,role,password_set,created_at)
          VALUES (?,?,?,?,'researcher',0,?)`,
      ).run(email, name, email, unusable, now());
      audit(db, null, 'self sign-up', 'account.signed_up', 'Signed up with ' + email + '.');
      return linkFor(accountByEmail(email));
    })();
    res.status(202).json(accepted);
    if (send) sendAccountLink(linkContext(req), send.account, send.purpose).catch(() => false);
  });
  app.post('/api/auth/forgot', limiter, (req, res) => {
    const input = z.object({ email: z.string().max(320) }).parse(req.body);
    const email = normalizeEmail(input.email);
    const send = email ? linkFor(accountByEmail(email)) : null;
    res.status(202).json(accepted);
    if (send) sendAccountLink(linkContext(req), send.account, send.purpose).catch(() => false);
  });
  app.post('/api/auth/set-password', limiter, async (req, res) => {
    const input = z
      .object({
        token: z.string().max(200),
        password: z.string().min(15).max(128),
        remember: z.boolean().default(false),
      })
      .parse(req.body);
    const user = await redeemLink(db, input.token, input.password);
    res.json(createSession(res, user, input.remember));
  });
  app.use('/api', (req, _res, next) => {
    if (req.path === '/health') return next();
    if (!req.user) throw new HttpError(401, sessionExpired);
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      req.headers['x-csrf-token'] !== req.csrfToken
    )
      throw new HttpError(
        403,
        'The security token is missing or expired. Reload the page and retry.',
      );
    // While the Manager is viewing IMT as someone else, every write is refused here before any
    // route runs. The only exceptions are signing out and ending/switching View as.
    if (
      req.viewAs &&
      ((!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        !isViewAsAllowedWrite(req.method, req.path)) ||
        req.path === '/integrations/upwork/callback')
    )
      throw new HttpError(403, VIEW_AS_READ_ONLY_ERROR);
    runWithAuditActor(req.user.id, next);
  });
  app.post('/api/auth/logout', (req, res) => {
    db.transaction(() => {
      if (req.viewAs) {
        audit(
          db,
          null,
          req.user.name,
          'view_as.ended',
          `Stopped viewing as ${viewAsAuditLabel(req.viewAs)} (signed out)`,
        );
      }
      db.prepare('DELETE FROM sessions WHERE token_hash=?').run(req.sessionHash);
    })();
    res.clearCookie(COOKIE, cookieOptions).json({ ok: true });
  });
  app.post('/api/auth/password', passwordLimiter, async (req, res) => {
    const input = z
      .object({
        current_password: z.string().max(128),
        password: z.string().min(15).max(128),
      })
      .parse(req.body);
    const row = db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(req.user.id) as {
      password_hash: string;
    };
    if (!(await passwordMatches(input.current_password, row.password_hash)))
      throw new HttpError(400, 'Current password is incorrect.');
    const encoded = await passwordHash(input.password);
    // The replacement session keeps the length the person chose when they signed in.
    const current = db
      .prepare('SELECT expires_at FROM sessions WHERE token_hash=?')
      .get(req.sessionHash) as { expires_at: number } | undefined;
    const remembered = Boolean(current && current.expires_at - Date.now() > SESSION_LIFETIME);
    db.transaction(() => {
      db.prepare('UPDATE accounts SET password_hash=? WHERE id=?').run(encoded, req.user.id);
      db.prepare('DELETE FROM sessions WHERE account_id=?').run(req.user.id);
      voidLinks(db, req.user.id);
    })();
    res.json(createSession(res, req.user, remembered));
  });
  app.get('/api/account/admins', (_req, res) => {
    const admins = db
      .prepare(
        "SELECT name FROM accounts WHERE role='admin' AND active=1 AND removed_at IS NULL AND password_set=1 ORDER BY id",
      )
      .all() as Array<{ name: string }>;
    res.json(admins.map((row) => ({ name: row.name })));
  });
  app.get('/api/users', adminOnly, (req, res) => {
    const includeRemoved = req.query.include_removed === '1';
    const accounts = db
      .prepare(
        'SELECT id,username,name,email,role,active,removed_at,password_set,last_seen_at FROM accounts' +
          (includeRemoved ? '' : ' WHERE removed_at IS NULL') +
          ' ORDER BY id',
      )
      .all() as Array<
      User & {
        email: string | null;
        active: number;
        removed_at: string | null;
        password_set: number;
        last_seen_at: string | null;
      }
    >;
    const memberships = db
      .prepare('SELECT account_id,project_id FROM project_members')
      .all() as Array<{ account_id: number; project_id: number }>;
    const openTokens = new Map<number, boolean | null>();
    for (const row of db
      .prepare(
        'SELECT account_id, delivered FROM account_tokens WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC',
      )
      .all(Date.now()) as Array<{ account_id: number; delivered: number | null }>) {
      if (!openTokens.has(row.account_id)) {
        openTokens.set(row.account_id, row.delivered === null ? null : Boolean(row.delivered));
      }
    }
    res.json(
      accounts.map((account) => ({
        id: account.id,
        username: account.username,
        name: account.name,
        email: account.email,
        role: account.role,
        status: accountStatus(account),
        ...(account.removed_at && { removed_at: account.removed_at }),
        project_ids: memberships
          .filter((row) => row.account_id === account.id)
          .map((row) => row.project_id),
        last_seen_at: account.last_seen_at,
        link_pending: openTokens.has(account.id),
        link_delivered: openTokens.get(account.id) ?? null,
      })),
    );
  });
  // Administrators reach every project by role, so assignment is stored for researchers only.
  app.put('/api/users/:id/projects', adminOnly, (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const input = z
      .object({ project_ids: z.array(z.number().int().positive()).max(200) })
      .strict()
      .parse(req.body);
    const account = db
      .prepare('SELECT id,name,role,removed_at FROM accounts WHERE id=?')
      .get(id) as
      | { id: number; name: string; role: User['role']; removed_at: string | null }
      | undefined;
    if (!account) throw new HttpError(404, 'Account not found.');
    if (account.removed_at) throw new HttpError(400, 'This account has been removed.');
    const wanted = [...new Set(input.project_ids)];
    let released = 0;
    db.transaction(() => {
      for (const projectId of wanted)
        if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId))
          throw new HttpError(404, 'Project ' + projectId + ' not found.');
      const lost = (
        db.prepare('SELECT project_id FROM project_members WHERE account_id=?').all(id) as Array<{
          project_id: number;
        }>
      )
        .map((row) => row.project_id)
        .filter((projectId) => !wanted.includes(projectId));
      db.prepare('DELETE FROM project_members WHERE account_id=?').run(id);
      const add = db.prepare(
        'INSERT INTO project_members (project_id,account_id,assigned_by,assigned_at) VALUES (?,?,?,?)',
      );
      for (const projectId of wanted) add.run(projectId, id, req.user.name, now());
      audit(
        db,
        null,
        req.user.name,
        'account.projects_assigned',
        account.name + ': ' + (wanted.length ? wanted.join(', ') : 'no projects'),
      );
      // An administrator reaches every project by role, so a membership change takes nothing away.
      if (account.role !== 'admin') released = releaseAssignments(db, account, lost, req.user.name);
    })();
    res.json({ id, project_ids: wanted, released });
  });
  app.post('/api/users/invite', adminOnly, async (req, res) => {
    const input = z
      .object({
        name: requiredText(120),
        email: z.string().max(320),
        role: z.enum(roles).default('researcher'),
        project_ids: z.array(z.number().int().positive()).max(200).default([]),
      })
      .strict()
      .parse(req.body);
    const email = normalizeEmail(input.email);
    if (!email) throw new HttpError(400, 'Enter a valid email address.');
    const name = input.name.replace(/\p{Cc}+/gu, ' ').trim();
    if (!name) throw new HttpError(400, 'Enter a name.');
    const wanted = [...new Set(input.project_ids)];
    const unusable = await passwordHash(crypto.randomBytes(32).toString('hex'));
    const id = db.transaction(() => {
      if (db.prepare('SELECT 1 FROM accounts WHERE email=? OR username=?').get(email, email))
        throw new HttpError(409, 'An account with that email address already exists.');
      for (const projectId of wanted)
        if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId))
          throw new HttpError(404, 'Project ' + projectId + ' not found.');
      assertCanAdd(db, 'seats');
      const createdId = Number(
        db
          .prepare(
            `INSERT INTO accounts (username,name,email,password_hash,role,password_set,created_at)
              VALUES (?,?,?,?,?,0,?)`,
          )
          .run(email, name, email, unusable, input.role, now()).lastInsertRowid,
      );
      const add = db.prepare(
        'INSERT INTO project_members (project_id,account_id,assigned_by,assigned_at) VALUES (?,?,?,?)',
      );
      for (const projectId of wanted) add.run(projectId, createdId, req.user.name, now());
      audit(db, null, req.user.name, 'account.invited', `${name} (${email}, ${input.role})`);
      return createdId;
    })();
    const emailed = await sendAccountLink(linkContext(req), { id, name, email }, 'invite');
    res.status(201).json({ id, emailed });
  });
  app.post('/api/users/:id/link', adminOnly, resetLimiter, async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const input = z.object({ deliver: z.boolean() }).strict().parse(req.body);
    const account = db
      .prepare('SELECT id,name,email,active,removed_at,password_set FROM accounts WHERE id=?')
      .get(id) as
      | {
          id: number;
          name: string;
          email: string | null;
          active: number;
          removed_at: string | null;
          password_set: number;
        }
      | undefined;
    if (!account) throw new HttpError(404, 'Account not found.');
    if (account.removed_at) throw new HttpError(400, 'This account has been removed.');
    if (!account.active) throw new HttpError(400, 'Restore this account before issuing a link.');
    const purpose = account.password_set ? 'reset' : 'invite';
    const ctx = linkContext(req);
    if (input.deliver) {
      if (!account.email) throw new HttpError(400, 'Add an email address before sending a link.');
      const emailed = await sendAccountLink(
        ctx,
        { id: account.id, name: account.name, email: account.email },
        purpose,
      );
      audit(
        db,
        null,
        req.user.name,
        'account.link_sent',
        `${purpose === 'invite' ? 'Invite' : 'Reset'} link ${emailed ? 'emailed' : 'attempted'} for ${account.name}.`,
      );
      res.json({ emailed });
      return;
    }
    if (!ctx.origin)
      throw new HttpError(400, 'Set the public application origin before generating a sign-in link.');
    const token = issueLink(db, account.id, purpose);
    const link = linkUrl(ctx.origin, token);
    audit(
      db,
      null,
      req.user.name,
      'account.link_copied',
      `${purpose === 'invite' ? 'Invite' : 'Reset'} link generated for ${account.name}.`,
    );
    res.json({ link });
  });
  app.post('/api/users', adminOnly, async (req, res) => {
    const input = credentialsSchema.extend({ role: z.enum(roles) }).parse(req.body);
    const encoded = await passwordHash(input.password);
    if (
      db
        .prepare('SELECT 1 FROM accounts WHERE username=? OR email=?')
        .get(input.username, input.username)
    )
      throw new HttpError(409, 'That username already exists.');
    assertCanAdd(db, 'seats');
    const id = db
      .prepare(
        'INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES (?,?,?,?,?)',
      )
      .run(input.username, input.name, encoded, input.role, now()).lastInsertRowid;
    audit(db, null, req.user.name, 'account.created', input.username);
    res.status(201).json({ id: Number(id) });
  });
  /**
   * An account without an email address has no self-service reset: a colleague who forgets
   * their password needs an administrator to issue a new one. The server generates it and accepts
   * nothing from the caller, because a supplied value would let an administrator quietly plant a
   * password they know on someone else's account. It is in this one response and nowhere else.
   */
  app.post('/api/users/:id/password', adminOnly, resetLimiter, async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    z.object({})
      .strict()
      .parse(req.body || {});
    if (id === req.user.id)
      throw new HttpError(400, 'Change your own password under Your password instead.');
    const account = db
      .prepare('SELECT id,name,email,active,removed_at FROM accounts WHERE id=?')
      .get(id) as
      | { id: number; name: string; email: string | null; active: number; removed_at: string | null }
      | undefined;
    if (!account) throw new HttpError(404, 'Account not found.');
    if (account.removed_at) throw new HttpError(400, 'This account has been removed.');
    if (!account.active)
      throw new HttpError(400, 'Activate this account before issuing a new password.');
    if (account.email)
      throw new HttpError(400, 'Use Send reset link for accounts with an email address.');
    const password = await resetAccountPassword(db, account, req.user.name);
    res.json({ id: account.id, name: account.name, password });
  });
  app.patch('/api/users/:id', adminOnly, (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const input = z
      .object({
        active: z.boolean().optional(),
        role: z.enum(roles).optional(),
        email: z.string().max(320).optional(),
        name: requiredText(120).optional(),
      })
      .strict()
      .refine(
        (value) =>
          value.active !== undefined ||
          value.role !== undefined ||
          value.email !== undefined ||
          value.name !== undefined,
        { message: 'Provide at least one field to update.' },
      )
      .parse(req.body);
    const normalizedEmail =
      input.email === undefined ? undefined : normalizeEmail(input.email);
    if (input.email !== undefined && !normalizedEmail)
      throw new HttpError(400, 'Enter a valid email address.');
    const cleanName =
      input.name === undefined ? undefined : input.name.replace(/\p{Cc}+/gu, ' ').trim();
    if (input.name !== undefined && !cleanName) throw new HttpError(400, 'Enter a name.');
    let released = 0;
    db.transaction(() => {
      const account = db
        .prepare('SELECT id,username,name,email,role,active,removed_at FROM accounts WHERE id=?')
        .get(id) as
        | {
            id: number;
            username: string;
            name: string;
            email: string | null;
            role: User['role'];
            active: number;
            removed_at: string | null;
          }
        | undefined;
      if (!account) throw new HttpError(404, 'Account not found.');
      if (account.removed_at) throw new HttpError(400, 'This account has been removed.');
      if (
        normalizedEmail !== undefined &&
        db
          .prepare('SELECT 1 FROM accounts WHERE id!=? AND (email=? OR username=?)')
          .get(id, normalizedEmail, normalizedEmail)
      )
        throw new HttpError(409, 'An account with that email address already exists.');
      const revoking = input.active === false && Boolean(account.active);
      const demoting =
        input.role !== undefined && input.role !== 'admin' && account.role === 'admin';
      if (revoking || demoting) lastAdminGuard(db, id);
      if (id === req.user.id && input.active === false)
        throw new HttpError(400, 'You cannot deactivate your own account.');
      if (id === req.user.id && input.role !== undefined && input.role !== account.role)
        throw new HttpError(400, 'You cannot change your own role.');
      if (input.active !== undefined) {
        if (input.active && !account.active) assertCanAdd(db,'seats');
        db.prepare('UPDATE accounts SET active=? WHERE id=?').run(Number(input.active), id);
        db.prepare('DELETE FROM sessions WHERE account_id=?').run(id);
        if (!input.active) voidLinks(db, id);
        audit(db, null, req.user.name, 'account.access_changed', String(id) + ': ' + input.active);
        // A deactivated account cannot reach any project, not even one it administers.
        if (!input.active) released += releaseAssignments(db, account, null, req.user.name);
      }
      if (input.role !== undefined && input.role !== account.role) {
        db.prepare('UPDATE accounts SET role=? WHERE id=?').run(input.role, id);
        audit(
          db,
          null,
          req.user.name,
          'account.role_changed',
          `${account.name}: ${account.role} -> ${input.role}`,
        );
        if (input.active !== false) {
          if (input.role === 'sales' || account.role === 'sales') {
            released += releaseAssignments(db, account, null, req.user.name);
          } else if (account.role === 'admin' && input.role !== 'admin') {
            const nonMemberProjects = (
              db
                .prepare(
                  `SELECT DISTINCT project_id FROM leads
                    WHERE assigned_to=?
                      AND project_id NOT IN (SELECT project_id FROM project_members WHERE account_id=?)`,
                )
                .all(id, id) as Array<{ project_id: number }>
            ).map((row) => row.project_id);
            released += releaseAssignments(db, account, nonMemberProjects, req.user.name);
          }
        }
      }
      const oldEmail = account.email ? normalizeEmail(account.email) : null;
      if (normalizedEmail !== undefined && normalizedEmail !== oldEmail) {
        if (oldEmail !== null && normalizeEmail(account.username) === oldEmail) {
          db.prepare('UPDATE accounts SET email=?,username=? WHERE id=?').run(
            normalizedEmail,
            normalizedEmail,
            id,
          );
        } else {
          db.prepare('UPDATE accounts SET email=? WHERE id=?').run(normalizedEmail, id);
        }
        voidLinks(db, id);
        audit(db, null, req.user.name, 'account.email_changed', `${account.name}: ${normalizedEmail}`);
      }
      if (cleanName !== undefined && cleanName !== account.name) {
        db.prepare('UPDATE accounts SET name=? WHERE id=?').run(cleanName, id);
        audit(db, null, req.user.name, 'account.name_changed', `${account.name} -> ${cleanName}`);
      }
    })();
    res.json({ ok: true, released });
  });
  app.delete('/api/users/:id', adminOnly, (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    let released = 0;
    db.transaction(() => {
      const account = db
        .prepare('SELECT id,name,role,active,removed_at FROM accounts WHERE id=?')
        .get(id) as
        | {
            id: number;
            name: string;
            role: User['role'];
            active: number;
            removed_at: string | null;
          }
        | undefined;
      if (!account) throw new HttpError(404, 'Account not found.');
      if (account.removed_at) throw new HttpError(400, 'This account has already been removed.');
      lastAdminGuard(db, id);
      if (id === req.user.id) throw new HttpError(400, 'You cannot remove your own account.');
      db.prepare('UPDATE accounts SET removed_at=?,active=0 WHERE id=?').run(now(), id);
      db.prepare('DELETE FROM sessions WHERE account_id=?').run(id);
      voidLinks(db, id);
      released = releaseAssignments(db, account, null, req.user.name);
      audit(db, null, req.user.name, 'account.removed', account.name + ' removed.');
    })();
    res.json({ ok: true, released });
  });
  app.post('/api/users/:id/restore', adminOnly, (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    db.transaction(() => {
      const account = db.prepare('SELECT name,removed_at FROM accounts WHERE id=?').get(id) as
        | { name: string; removed_at: string | null }
        | undefined;
      if (!account) throw new HttpError(404, 'Account not found.');
      if (account.removed_at === null) throw new HttpError(400, 'This account is not removed.');
      assertCanAdd(db, 'seats');
      // Removal leaves membership rows behind. Reactivating them would grant access immediately.
      db.prepare('DELETE FROM project_members WHERE account_id=?').run(id);
      db.prepare('UPDATE accounts SET removed_at=NULL,active=1 WHERE id=?').run(id);
      audit(db, null, req.user.name, 'account.restored', account.name + ' restored.');
    })();
    res.json({ ok: true });
  });
  // Manager-only, read-only "View as" display mode stored on the Manager's own session.
  // Never changes req.user or any authorization check; the read-only gate above blocks writes.
  app.post('/api/admin/view-as', adminOnly, (req, res) => {
    const input = z
      .object({ account_id: z.number().int().positive() })
      .strict()
      .parse(req.body);
    const target = db
      .prepare('SELECT id,name,role,active,removed_at,password_set FROM accounts WHERE id=?')
      .get(input.account_id) as
      | {
          id: number;
          name: string;
          role: Role;
          active: number;
          removed_at: string | null;
          password_set: number;
        }
      | undefined;
    if (!target) throw new HttpError(404, 'Account not found.');
    if (target.id === req.user.id)
      throw new HttpError(400, 'You are already viewing your own account.');
    if (target.role === 'admin')
      throw new HttpError(400, 'You cannot view as another Manager.');
    if (target.removed_at) throw new HttpError(400, 'This account has been removed.');
    if (!target.active) throw new HttpError(400, 'This account has been revoked.');
    if (!target.password_set)
      throw new HttpError(400, 'This account has not finished setting up yet.');
    const next: ViewAsSession = { id: target.id, name: target.name, role: target.role };
    db.transaction(() => {
      if (req.viewAs && req.viewAs.id !== next.id) {
        audit(
          db,
          null,
          req.user.name,
          'view_as.ended',
          `Stopped viewing as ${viewAsAuditLabel(req.viewAs)}`,
        );
      }
      if (!req.viewAs || req.viewAs.id !== next.id) {
        db.prepare(
          'UPDATE sessions SET view_as_account_id=?, view_as_started_at=? WHERE token_hash=?',
        ).run(next.id, now(), req.sessionHash);
        audit(
          db,
          null,
          req.user.name,
          'view_as.started',
          `Viewing as ${viewAsAuditLabel(next)}`,
        );
      }
    })();
    res.json({ view_as: viewAsPayload(next) });
  });
  app.delete('/api/admin/view-as', adminOnly, (req, res) => {
    db.transaction(() => {
      if (req.viewAs) {
        db.prepare(
          'UPDATE sessions SET view_as_account_id=NULL, view_as_started_at=NULL WHERE token_hash=?',
        ).run(req.sessionHash);
        audit(
          db,
          null,
          req.user.name,
          'view_as.ended',
          `Stopped viewing as ${viewAsAuditLabel(req.viewAs)}`,
        );
      }
    })();
    res.json({ view_as: null });
  });
}
