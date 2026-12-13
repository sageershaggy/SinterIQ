import express, { type Express, type Request, type Response } from 'express';
import {
  ipKeyGenerator,
  rateLimit,
  type ClientRateLimitInfo,
  type Store,
} from 'express-rate-limit';
import { z } from 'zod';
import { audit, hash, type DB, type Secrets } from './database';
import { recordFieldChanges } from './field-history';
import { findDuplicate, insertLead } from './lead-import';
import { recordIntake } from './intake';
import { advanceStage } from './stages';
import { emailAddress, phoneNumber } from './validation';
import { notifyLead } from './workspace';
import { escapeHtml } from '../shared/email-html';

/**
 * Public campaign form (GET/HEAD/POST /c/:token).
 *
 * This is the third public route outside /api (after unsubscribe and the open pixel).
 * No workspace session is read or required; the 64-hex campaign token (stored only as a SHA-256
 * hash) is the sole authority, and it can only create a New company or record a repeat submission
 * inside that campaign's project.
 */

const TOKEN_RE = /^[a-f0-9]{64}$/;
const SINGLE_LINE_FORBIDDEN = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const ASK_FORBIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const SPAM_NAME_RE = /(?:http|www\.|<)/i;
const SPAM_URL_RE = /(?:https?:\/\/|www\.)\S+/gi;

const MIN_FILL_MS = 2_000;
const MAX_TOKEN_AGE_MS = 2 * 60 * 60 * 1000;
const NOTIFY_WINDOW_MS = 60 * 60 * 1000;

const ALLOWED_FIELDS = new Set([
  'company',
  'name',
  'email',
  'phone',
  'ask',
  'consent',
  'homepage',
  't',
]);

const FIELD_LABELS: Record<string, string> = {
  company: 'Company',
  name: 'Your name',
  email: 'Work email',
  phone: 'Phone',
  ask: 'What do you need?',
  consent: 'Consent',
};

type StatColumn = 'created' | 'duplicate' | 'spam' | 'invalid' | 'refused' | 'capped';

interface LiveCampaignRow {
  id: number;
  project_id: number;
  name: string;
  channel: string;
  brand_id: number;
  brand_name: string;
  service: string;
  lane: string;
  headline: string;
  intro: string;
  consent_text: string;
  privacy_url: string;
  assign_to: number | null;
  status: string;
  daily_cap: number;
  revision: number;
}

const PAGE_STYLES = `
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #f6f7f9;
    color: #16181d;
    line-height: 1.5;
    padding: 32px 16px;
  }
  main {
    max-width: 520px;
    margin: 0 auto;
    background: #ffffff;
    border: 1px solid #e2e5ec;
    border-radius: 12px;
    padding: 28px 24px;
  }
  .brand {
    font-size: 13px;
    font-weight: 600;
    color: #2f6f4e;
    letter-spacing: 0.02em;
    margin: 0 0 6px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 22px;
    line-height: 1.25;
  }
  .intro {
    margin: 0 0 18px;
    color: #4b5563;
    font-size: 15px;
  }
  .hint {
    margin: 0 0 18px;
    color: #5b6472;
    font-size: 13px;
  }
  .alert {
    margin: 0 0 18px;
    padding: 12px 14px;
    border-radius: 8px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #991b1b;
    font-size: 14px;
  }
  .field {
    margin-bottom: 14px;
  }
  label {
    display: block;
    font-size: 14px;
    font-weight: 500;
    margin-bottom: 5px;
  }
  input[type="text"],
  input[type="email"],
  input[type="tel"],
  textarea {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid #cfd6e1;
    border-radius: 8px;
    font: inherit;
    font-size: 15px;
    color: #16181d;
    background: #ffffff;
  }
  textarea { resize: vertical; min-height: 92px; }
  .consent {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin: 18px 0;
    font-weight: 400;
    font-size: 13px;
    color: #374151;
  }
  .consent input[type="checkbox"] {
    margin-top: 3px;
    flex-shrink: 0;
  }
  .consent a { color: #2f6f4e; }
  button[type="submit"] {
    width: 100%;
    padding: 11px 16px;
    border: 0;
    border-radius: 8px;
    background: #2f6f4e;
    color: #ffffff;
    font: inherit;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
  }
  .hp {
    position: absolute;
    left: -10000px;
    top: auto;
    width: 1px;
    height: 1px;
    overflow: hidden;
  }
`;

function renderMessagePage(title: string, message: string): string {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' +
    escapeHtml(title) +
    '</title><style>' +
    PAGE_STYLES +
    '</style></head><body><main><h1>' +
    escapeHtml(title) +
    '</h1><p>' +
    escapeHtml(message) +
    '</p></main></body></html>'
  );
}

const NOT_FOUND_HTML = renderMessagePage('Form not available', 'This form is not available.');
const THANK_YOU_HTML = renderMessagePage(
  'Thank you',
  'Thank you. We have your details and will be in touch.',
);
const RATE_LIMIT_HTML = renderMessagePage(
  'Too many requests',
  'Too many requests. Please try again later.',
);
const DAILY_CAP_HTML = renderMessagePage('Form closed', 'This form is closed for today.');
const FORBIDDEN_HTML = renderMessagePage('Request refused', 'This request could not be accepted.');
const TOO_LARGE_HTML = renderMessagePage('Submission too large', 'This submission is too large.');
const METHOD_NOT_ALLOWED_HTML = renderMessagePage('Method not allowed', 'Method not allowed.');

function safeHttpsPrivacyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return trimmed;
    }
  } catch {
    return '';
  }
  return '';
}

function renderFormPage(
  campaign: Pick<
    LiveCampaignRow,
    'brand_name' | 'name' | 'headline' | 'intro' | 'consent_text' | 'privacy_url'
  >,
  timeToken: string,
  errorMessage?: string,
  invalidLabels?: string[],
): string {
  const title = campaign.headline.trim() || campaign.name;
  const privacyHref = safeHttpsPrivacyUrl(campaign.privacy_url);
  const privacyLink = privacyHref
    ? ' <a href="' +
      escapeHtml(privacyHref) +
      '" target="_blank" rel="noreferrer noopener">Privacy notice</a>'
    : '';
  const alertHtml = errorMessage
    ? '<div class="alert" role="alert">' +
      escapeHtml(errorMessage) +
      (invalidLabels && invalidLabels.length > 0
        ? ' Check: ' + invalidLabels.map(escapeHtml).join(', ') + '.'
        : '') +
      '</div>'
    : '';
  const introHtml = campaign.intro.trim()
    ? '<p class="intro">' + escapeHtml(campaign.intro.trim()) + '</p>'
    : '';

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' +
    escapeHtml(title) +
    '</title><style>' +
    PAGE_STYLES +
    '</style></head><body><main>' +
    (campaign.brand_name ? '<p class="brand">' + escapeHtml(campaign.brand_name) + '</p>' : '') +
    '<h1>' +
    escapeHtml(title) +
    '</h1>' +
    introHtml +
    '<p class="hint">Write the company name, and an email or a phone number.</p>' +
    alertHtml +
    '<form method="post" accept-charset="UTF-8">' +
    '<div class="field"><label for="f-company">Company</label>' +
    '<input id="f-company" name="company" type="text" required maxlength="200" autocomplete="organization"></div>' +
    '<div class="field"><label for="f-name">Your name</label>' +
    '<input id="f-name" name="name" type="text" maxlength="120" autocomplete="name"></div>' +
    '<div class="field"><label for="f-email">Work email</label>' +
    '<input id="f-email" name="email" type="email" maxlength="200" autocomplete="email"></div>' +
    '<div class="field"><label for="f-phone">Phone</label>' +
    '<input id="f-phone" name="phone" type="tel" maxlength="40" autocomplete="tel"></div>' +
    '<div class="field"><label for="f-ask">What do you need?</label>' +
    '<textarea id="f-ask" name="ask" rows="4" maxlength="1000"></textarea></div>' +
    '<div class="hp" aria-hidden="true"><label for="f-homepage">Leave this empty</label>' +
    '<input id="f-homepage" name="homepage" type="text" value="" tabindex="-1" autocomplete="off" aria-hidden="true"></div>' +
    '<input type="hidden" name="t" value="' +
    escapeHtml(timeToken) +
    '">' +
    '<label class="consent"><input type="checkbox" name="consent" value="yes" required><span>' +
    escapeHtml(campaign.consent_text) +
    privacyLink +
    '</span></label>' +
    '<button type="submit">Send</button>' +
    '</form></main></body></html>'
  );
}

function setFormHeaders(res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function extractRawToken(req: Request): string {
  return req.path.startsWith('/') ? req.path.slice(1) : req.path;
}

/**
 * In-memory rate-limit store wired to an injectable clock so production uses wall time while
 * deterministic tests can advance time across 10-minute / 1-hour windows without sleeping.
 */
class ClockMemoryStore implements Store {
  localKeys = true;
  private windowMs = 60_000;
  private hits = new Map<string, { totalHits: number; resetTime: Date }>();
  private interval?: NodeJS.Timeout;

  constructor(private readonly nowMs: () => number) {}

  init(options: { windowMs: number }) {
    this.windowMs = options.windowMs;
    if (this.interval) clearInterval(this.interval);
    this.interval = setInterval(() => this.prune(), Math.min(this.windowMs, 60 * 60_000));
    this.interval.unref?.();
  }

  private prune() {
    const now = this.nowMs();
    for (const [key, entry] of this.hits) {
      if (entry.resetTime.getTime() <= now) this.hits.delete(key);
    }
  }

  get(key: string): ClientRateLimitInfo | undefined {
    const entry = this.hits.get(key);
    if (!entry || entry.resetTime.getTime() <= this.nowMs()) return undefined;
    return entry;
  }

  increment(key: string): ClientRateLimitInfo {
    const now = this.nowMs();
    let entry = this.hits.get(key);
    if (!entry || entry.resetTime.getTime() <= now) {
      if (this.hits.size >= 50_000) this.prune();
      entry = { totalHits: 0, resetTime: new Date(now + this.windowMs) };
      this.hits.set(key, entry);
    }
    entry.totalHits += 1;
    return entry;
  }

  decrement(key: string) {
    const entry = this.hits.get(key);
    if (entry && entry.totalHits > 0) entry.totalHits -= 1;
  }

  resetKey(key: string) {
    this.hits.delete(key);
  }

  resetAll() {
    this.hits.clear();
  }

  shutdown() {
    if (this.interval) clearInterval(this.interval);
    this.hits.clear();
  }
}

function normalizeSingleLine(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ');
}

function singleLineField(min: number, max: number) {
  return z
    .string()
    .refine((v) => !SINGLE_LINE_FORBIDDEN.test(v), 'Invalid character.')
    .transform(normalizeSingleLine)
    .refine((v) => v.length >= min && v.length <= max, 'Invalid length.');
}

const askField = z
  .string()
  .transform((v) => v.replace(/\r\n/g, '\n'))
  .refine((v) => !ASK_FORBIDDEN.test(v), 'Invalid character.')
  .transform((v) => v.normalize('NFC').trim())
  .refine((v) => v.length <= 1000, 'Invalid length.');

const submissionSchema = z
  .object({
    company: singleLineField(1, 200),
    name: singleLineField(0, 120).optional().default(''),
    email: singleLineField(0, 200)
      .transform((v) => v.toLowerCase())
      .pipe(emailAddress)
      .optional()
      .default(''),
    phone: singleLineField(0, 40).pipe(phoneNumber).optional().default(''),
    ask: askField.optional().default(''),
    consent: z.literal('yes'),
    homepage: z.literal('').optional().default(''),
    t: z.string().min(1).max(512),
  })
  .strict();

export function installCampaignForm(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    origin: string;
    clock?: () => number;
  },
) {
  const { db, secrets, origin } = deps;
  const nowMs = () => (deps.clock ? deps.clock() : Date.now());
  const nowIso = () => new Date(nowMs()).toISOString();
  const utcDay = () => nowIso().slice(0, 10);
  const utcDayStart = () => utcDay() + 'T00:00:00.000Z';

  function secondsUntilNextUtcDay(): number {
    const ms = nowMs();
    const d = new Date(ms);
    const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    return Math.max(1, Math.ceil((nextMidnight - ms) / 1000));
  }

  function mintTimeToken(campaignId: number): string {
    return secrets.encrypt(JSON.stringify({ c: campaignId, i: nowMs() }));
  }

  function verifyTimeToken(
    raw: unknown,
    campaignId: number,
  ): { status: 'ok' } | { status: 'invalid' } | { status: 'too_fast' } {
    if (typeof raw !== 'string' || !raw.startsWith('enc:v1:') || raw.length > 512) {
      return { status: 'invalid' };
    }
    try {
      const plain = secrets.decrypt(raw);
      const parsed = JSON.parse(plain) as { c?: unknown; i?: unknown };
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        typeof parsed.c !== 'number' ||
        !Number.isInteger(parsed.c) ||
        parsed.c !== campaignId ||
        typeof parsed.i !== 'number' ||
        !Number.isFinite(parsed.i)
      ) {
        return { status: 'invalid' };
      }
      const ageMs = nowMs() - parsed.i;
      if (ageMs > MAX_TOKEN_AGE_MS) return { status: 'invalid' };
      if (ageMs < MIN_FILL_MS) return { status: 'too_fast' };
      return { status: 'ok' };
    } catch {
      return { status: 'invalid' };
    }
  }

  function findLiveCampaign(token: string): LiveCampaignRow | null {
    const row = db
      .prepare(
        `SELECT c.id, c.project_id, c.name, c.channel, c.brand_id, c.service, c.lane,
                c.headline, c.intro, c.consent_text, c.privacy_url, c.assign_to,
                c.status, c.daily_cap, c.revision,
                COALESCE(b.name, '') AS brand_name
         FROM campaigns c
         JOIN projects p ON p.id = c.project_id
         LEFT JOIN brands b ON b.id = c.brand_id
         WHERE c.token_hash = ? AND p.archived_at IS NULL`,
      )
      .get(hash(token)) as LiveCampaignRow | undefined;
    if (!row || row.status !== 'LIVE') return null;
    return row;
  }

  function incrementStat(campaignId: number, projectId: number, column: StatColumn): number {
    const row = db
      .prepare(
        `INSERT INTO campaign_form_stats (campaign_id, project_id, day, ${column})
         VALUES (?, ?, ?, 1)
         ON CONFLICT(campaign_id, day) DO UPDATE SET ${column} = ${column} + 1
         RETURNING ${column} AS count`,
      )
      .get(campaignId, projectId, utcDay()) as { count: number };
    return row.count;
  }

  function recordDailyCapHit(campaign: Pick<LiveCampaignRow, 'id' | 'project_id' | 'name'>) {
    const count = incrementStat(campaign.id, campaign.project_id, 'capped');
    if (count === 1) {
      const title = (campaign.name + ' reached its daily limit.').slice(0, 300);
      db.prepare(
        `INSERT INTO project_notifications (account_id, project_id, kind, title, created_at)
         SELECT id, ?, 'campaign_cap', ?, ?
         FROM accounts
         WHERE role = 'admin' AND active = 1 AND removed_at IS NULL`,
      ).run(campaign.project_id, title, nowIso());
    }
  }

  function isEligibleAssignee(projectId: number, accountId: number): boolean {
    const row = db
      .prepare(
        `SELECT a.id FROM accounts a
         WHERE a.id = ? AND a.active = 1 AND a.removed_at IS NULL AND a.role <> 'sales'
           AND (a.role = 'admin' OR EXISTS (
             SELECT 1 FROM project_members m WHERE m.project_id = ? AND m.account_id = a.id
           ))`,
      )
      .get(accountId, projectId);
    return Boolean(row);
  }

  function maybeNotifySubmission(
    campaign: Pick<LiveCampaignRow, 'id' | 'project_id' | 'name'>,
    leadId: number,
    assigneeId: number | null,
  ) {
    const metaKey = `campaign_notify:${campaign.id}:${campaign.project_id}`;
    const existing = db.prepare('SELECT value FROM meta WHERE key=?').get(metaKey) as
      | { value: string }
      | undefined;
    const current = nowMs();
    if (existing && current - Number(existing.value) < NOTIFY_WINDOW_MS) {
      return;
    }
    const title = `New companies came in from ${campaign.name}.`;
    if (assigneeId !== null) {
      notifyLead(db, campaign.project_id, leadId, 'campaign', title, assigneeId);
    } else {
      const managers = db
        .prepare("SELECT id FROM accounts WHERE role='admin' AND active=1 AND removed_at IS NULL")
        .all() as Array<{ id: number }>;
      for (const manager of managers) {
        notifyLead(db, campaign.project_id, leadId, 'campaign', title, manager.id);
      }
    }
    db.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    ).run(metaKey, String(current));
  }

  function recordRefusedForToken(rawToken: string) {
    if (!TOKEN_RE.test(rawToken)) return;
    const camp = findLiveCampaign(rawToken);
    if (camp) incrementStat(camp.id, camp.project_id, 'refused');
  }

  const clientIp = (req: Request) => ipKeyGenerator(req.ip || '0.0.0.0');

  function makeLimiter(windowMs: number, limit: number, keyGen: (req: Request) => string) {
    return rateLimit({
      windowMs,
      limit,
      standardHeaders: false,
      legacyHeaders: false,
      store: new ClockMemoryStore(nowMs),
      keyGenerator: keyGen,
      handler: (req, res) => {
        setFormHeaders(res);
        const rateInfo = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit;
        const resetMs = rateInfo?.resetTime?.getTime();
        const retryAfter = resetMs
          ? Math.max(1, Math.ceil((resetMs - nowMs()) / 1000))
          : Math.max(1, Math.ceil(windowMs / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        if (req.method === 'POST') {
          recordRefusedForToken(extractRawToken(req));
        }
        res.status(429).type('html').send(RATE_LIMIT_HTML);
      },
    });
  }

  const allLimit = makeLimiter(60_000, 60, clientIp);
  const postGlobalLimit = makeLimiter(60 * 60_000, 20, clientIp);
  const postCampaignLimit = makeLimiter(
    10 * 60_000,
    5,
    (req) => `${clientIp(req)}:${hash(extractRawToken(req)).slice(0, 16)}`,
  );

  const parseUrlencoded = express.urlencoded({
    extended: false,
    limit: '8kb',
    parameterLimit: 20,
  });

  const router = express.Router();

  // Step 2: headers on every response and method allowlist (GET, HEAD, POST only).
  router.use((req, res, next) => {
    setFormHeaders(res);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, HEAD, POST');
      res.status(405).type('html').send(METHOD_NOT_ALLOWED_HTML);
      return;
    }
    next();
  });

  // Step 3 (part 1): all /c/* requests per IP (60/min).
  router.use(allLimit);

  // GET and HEAD: read-only, never writes to DB.
  router.get('/{*token}', (req, res) => {
    const rawToken = extractRawToken(req);
    if (!TOKEN_RE.test(rawToken)) {
      res.status(404).type('html').send(NOT_FOUND_HTML);
      return;
    }
    const campaign = findLiveCampaign(rawToken);
    if (!campaign) {
      res.status(404).type('html').send(NOT_FOUND_HTML);
      return;
    }
    const timeToken = mintTimeToken(campaign.id);
    res.status(200).type('html').send(renderFormPage(campaign, timeToken));
  });

  // POST: strict ordered defense pipeline (steps 3-15).
  router.post(
    '/{*token}',
    // Step 3 (parts 2 & 3): per-IP hourly and per-IP+campaign 10-minute limits.
    postGlobalLimit,
    postCampaignLimit,
    // Step 4: token format check.
    (req, res, next) => {
      const rawToken = extractRawToken(req);
      if (!TOKEN_RE.test(rawToken)) {
        res.status(404).type('html').send(NOT_FOUND_HTML);
        return;
      }
      next();
    },
    // Step 5: Content-Type must be application/x-www-form-urlencoded.
    (req, res, next) => {
      const rawCt = req.headers['content-type'];
      const mediaType = typeof rawCt === 'string' ? rawCt.split(';', 1)[0].trim().toLowerCase() : '';
      if (mediaType !== 'application/x-www-form-urlencoded') {
        recordRefusedForToken(extractRawToken(req));
        res.status(415).type('html').send(FORBIDDEN_HTML);
        return;
      }
      next();
    },
    // Step 6: route-only 8 KB urlencoded body parser with HTML error handling.
    (req, res, next) => {
      parseUrlencoded(req, res, (err) => {
        if (err) {
          recordRefusedForToken(extractRawToken(req));
          const errObj = err as { status?: number; type?: string };
          const status =
            errObj.status === 413 ||
            errObj.type === 'entity.too.large' ||
            errObj.type === 'parameters.too.many'
              ? 413
              : 400;
          res
            .status(status)
            .type('html')
            .send(status === 413 ? TOO_LARGE_HTML : FORBIDDEN_HTML);
          return;
        }
        next();
      });
    },
    // Steps 7-15: Origin, campaign lookup, daily cap, honeypot, time token, validation, spam, transaction.
    (req, res) => {
      const rawToken = extractRawToken(req);

      // Step 7: Origin header check (absent allowed; null or mismatched origin refused 403).
      if (req.headers.origin !== undefined) {
        const expectedOrigin = origin || 'http://' + (req.headers.host || '');
        if (req.headers.origin !== expectedOrigin) {
          recordRefusedForToken(rawToken);
          res.status(403).type('html').send(FORBIDDEN_HTML);
          return;
        }
      }

      // Step 8: Campaign lookup (unknown, DRAFT, PAUSED all answer identical 404).
      const campaign = findLiveCampaign(rawToken);
      if (!campaign) {
        res.status(404).type('html').send(NOT_FOUND_HTML);
        return;
      }

      // Step 9: Daily cap fast check (also re-checked inside BEGIN IMMEDIATE transaction).
      const todayCount = (
        db
          .prepare('SELECT COUNT(*) n FROM campaign_submissions WHERE campaign_id=? AND created_at>=?')
          .get(campaign.id, utcDayStart()) as { n: number }
      ).n;
      if (todayCount >= campaign.daily_cap) {
        recordDailyCapHit(campaign);
        res.setHeader('Retry-After', String(secondsUntilNextUtcDay()));
        res.status(429).type('html').send(DAILY_CAP_HTML);
        return;
      }

      const rawBody =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

      // Step 10: Honeypot check (non-empty string -> silent drop, spam +1).
      if (typeof rawBody.homepage === 'string' && rawBody.homepage.length > 0) {
        incrementStat(campaign.id, campaign.project_id, 'spam');
        res.status(200).type('html').send(THANK_YOU_HTML);
        return;
      }

      // Step 11: Signed time token t.
      const timeCheck = verifyTimeToken(rawBody.t, campaign.id);
      if (timeCheck.status === 'invalid') {
        incrementStat(campaign.id, campaign.project_id, 'invalid');
        res
          .status(400)
          .type('html')
          .send(
            renderFormPage(
              campaign,
              mintTimeToken(campaign.id),
              'This page is out of date. Please reload it and try again.',
            ),
          );
        return;
      }
      if (timeCheck.status === 'too_fast') {
        incrementStat(campaign.id, campaign.project_id, 'spam');
        res.status(200).type('html').send(THANK_YOU_HTML);
        return;
      }

      // Step 12: Strict validation (no unknown fields, no repeated fields, strict char/length rules).
      const unknownKeys = Object.keys(rawBody).filter((k) => !ALLOWED_FIELDS.has(k));
      if (unknownKeys.length > 0) {
        incrementStat(campaign.id, campaign.project_id, 'invalid');
        res
          .status(400)
          .type('html')
          .send(
            renderFormPage(
              campaign,
              mintTimeToken(campaign.id),
              'Some details are missing or not valid. Please check the form and try again.',
            ),
          );
        return;
      }

      const plainBody: Record<string, unknown> = {};
      for (const key of Object.keys(rawBody)) {
        plainBody[key] = rawBody[key];
      }
      const parsed = submissionSchema.safeParse(plainBody);
      if (!parsed.success || (!parsed.data.email && !parsed.data.phone)) {
        incrementStat(campaign.id, campaign.project_id, 'invalid');
        const labelSet = new Set<string>();
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            const key = String(issue.path[0] ?? '');
            if (FIELD_LABELS[key]) labelSet.add(FIELD_LABELS[key]);
          }
        } else {
          labelSet.add(FIELD_LABELS.email);
          labelSet.add(FIELD_LABELS.phone);
        }
        res
          .status(400)
          .type('html')
          .send(
            renderFormPage(
              campaign,
              mintTimeToken(campaign.id),
              'Some details are missing or not valid. Please check the form and try again.',
              [...labelSet],
            ),
          );
        return;
      }

      const data = parsed.data;

      // Step 13: Spam heuristics (silent drop, spam +1).
      const askUrls = data.ask.match(SPAM_URL_RE) ?? [];
      if (
        askUrls.length > 2 ||
        SPAM_NAME_RE.test(data.company) ||
        SPAM_NAME_RE.test(data.name)
      ) {
        incrementStat(campaign.id, campaign.project_id, 'spam');
        res.status(200).type('html').send(THANK_YOU_HTML);
        return;
      }

      // Step 14: Single BEGIN IMMEDIATE transaction for dedupe, lead creation/attachment,
      // submission log, throttled notification, audit and stats.
      const commitSubmission = db.transaction(() => {
        const fresh = db
          .prepare(
            `SELECT c.id, c.project_id, c.name, c.channel, c.brand_id, c.service, c.lane,
                    c.headline, c.intro, c.consent_text, c.privacy_url, c.assign_to,
                    c.status, c.daily_cap, c.revision,
                    COALESCE(b.name, '') AS brand_name
             FROM campaigns c
             LEFT JOIN brands b ON b.id = c.brand_id
             WHERE c.id = ? AND c.project_id = ?`,
          )
          .get(campaign.id, campaign.project_id) as LiveCampaignRow | undefined;
        if (!fresh || fresh.status !== 'LIVE') {
          return { kind: 'closed' as const };
        }

        const countToday = (
          db
            .prepare(
              'SELECT COUNT(*) n FROM campaign_submissions WHERE campaign_id=? AND created_at>=?',
            )
            .get(fresh.id, utcDayStart()) as { n: number }
        ).n;
        if (countToday >= fresh.daily_cap) {
          recordDailyCapHit(fresh);
          return { kind: 'capped' as const };
        }

        const stamp = nowIso();
        const dupByName = findDuplicate(db, fresh.project_id, { name: data.company, website: '' });
        const dupByEmail =
          !dupByName && data.email
            ? (db
                .prepare(
                  `SELECT id FROM leads
                   WHERE project_id = ? AND contact_email <> '' AND lower(contact_email) = ?
                   LIMIT 1`,
                )
                .get(fresh.project_id, data.email) as { id: number } | undefined)
            : undefined;
        let existingId = dupByName?.id ?? dupByEmail?.id ?? null;

        let leadId: number;
        let outcome: 'CREATED' | 'DUPLICATE';
        const eligibleAssigneeId =
          fresh.assign_to !== null && isEligibleAssignee(fresh.project_id, fresh.assign_to)
            ? fresh.assign_to
            : null;

        if (existingId === null) {
          const inserted = insertLead(
            db,
            fresh.project_id,
            {
              name: data.company,
              website: '',
              country: '',
              city: '',
              industry: '',
              employee_count: '',
              contact_name: data.name,
              contact_role: '',
              contact_email: data.email,
              contact_phone: data.phone,
              notes: '',
              list_data: {},
            },
            {
              origin: 'person',
              actor: 'Campaign form',
              via: 'campaign',
              intake: { channel: 'campaign', detail: fresh.name },
              lane: fresh.lane,
              channel: fresh.channel,
            },
          );
          if (inserted.duplicate) {
            existingId = inserted.duplicate.id;
          } else {
            leadId = inserted.id!;
            outcome = 'CREATED';
            db.prepare(
              `UPDATE leads
               SET campaign_id = ?, lane = ?, channel = ?, brand_id = ?, created_at = ?, updated_at = ?
               WHERE id = ? AND project_id = ?`,
            ).run(
              fresh.id,
              fresh.lane,
              fresh.channel,
              fresh.brand_id,
              stamp,
              stamp,
              leadId,
              fresh.project_id,
            );
            recordFieldChanges(db, {
              projectId: fresh.project_id,
              leadId,
              before: {},
              after: { name: data.company },
              origin: 'person',
              actor: 'Campaign form',
            });
            if (eligibleAssigneeId !== null) {
              db.prepare(
                'UPDATE leads SET assigned_to = ?, assigned_at = ?, updated_at = ? WHERE id = ? AND project_id = ?',
              ).run(eligibleAssigneeId, stamp, stamp, leadId, fresh.project_id);
              advanceStage(db, { projectId: fresh.project_id, leadId, to: 'ASSIGNED' });
            }
          }
        }

        if (existingId !== null) {
          leadId = existingId;
          outcome = 'DUPLICATE';
        }

        const subInfo = db
          .prepare(
            `INSERT INTO campaign_submissions (
            project_id, campaign_id, campaign_revision, lead_id, outcome,
            company, contact_name, contact_email, contact_phone, ask,
            consent_text, consent_at, erased_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          )
          .run(
            fresh.project_id,
            fresh.id,
            fresh.revision,
            leadId!,
            outcome!,
            data.company,
            data.name,
            data.email,
            data.phone,
            data.ask,
            fresh.consent_text,
            stamp,
            stamp,
          );
        recordIntake(db, {
          projectId: fresh.project_id,
          leadId: leadId!,
          how: 'CAMPAIGN_FORM',
          detail: data.ask,
          campaignId: fresh.id,
          submissionId: Number(subInfo.lastInsertRowid),
          actorId: null,
          at: stamp,
        });

        maybeNotifySubmission(fresh, leadId!, eligibleAssigneeId);
        audit(db, fresh.project_id, 'Campaign form', 'campaign.submission', `${fresh.name}: ${outcome!}`);
        incrementStat(fresh.id, fresh.project_id, outcome! === 'CREATED' ? 'created' : 'duplicate');
        return { kind: 'ok' as const };
      });

      const result = commitSubmission.immediate();
      if (result.kind === 'closed') {
        res.status(404).type('html').send(NOT_FOUND_HTML);
        return;
      }
      if (result.kind === 'capped') {
        res.setHeader('Retry-After', String(secondsUntilNextUtcDay()));
        res.status(429).type('html').send(DAILY_CAP_HTML);
        return;
      }

      // Step 15: fixed thank-you page, never echoing visitor data.
      res.status(200).type('html').send(THANK_YOU_HTML);
    },
  );

  app.use('/c', router);
}
