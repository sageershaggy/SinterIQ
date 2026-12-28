import { signatureSchema, signatureText } from '../shared/signature';
import { designFromRow, saveDesign, mailboxTestBody, type SignatureRow } from './signature';
import { assertCanAdd, assertSenderAllowed } from './limits';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { mailboxBounceRate } from './bounces';
import { latestSendingCheck } from './sending-checks';
import { audit, now, type DB, type Secrets } from './database';
import {
  assertAddress,
  assertMailHost,
  getMailboxConfig,
  getProjectMailSettings,
  hasPostalAddress,
  missingPostalAddressWarning,
  saveProjectMailSettings,
  type Send,
} from './email';
import { checkedUrl } from './network';
import type { createMailbox } from './mailbox';
import {
  checkSendingDns,
  defaultResolveTxt,
  domainFromEmail,
  normalizeDkimSelector,
  type ResolveTxt,
} from './sending-dns';
import {
  DAILY_CAP_MAX,
  DAILY_CAP_MIN,
  effectiveCap,
  readSendingPolicy,
  sentToday,
  sentTodayByMailbox,
  validateWarmupStartDate,
  warmupState,
  type SendingPolicy,
} from './sending-policy';
import { emailAddress, HttpError, positiveId, text, webUrl } from './validation';
import type { DnsState, MailboxPublic } from '../shared/mailbox';
import type { Project, User } from '../shared/types';

const dkimSelectorSchema = z
  .string()
  .trim()
  .max(63)
  .refine((value) => value === '' || /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(value), {
    message: 'Enter a valid DKIM selector.',
  });

const createMailboxSchema = z
  .object({
    brand_id: z.number().int().positive(),
    owner_id: z.number().int().positive().nullable().optional().default(null),
    active: z.boolean().optional().default(true),
    host: text(253).default(''),
    port: z.coerce.number().int().min(1).max(65535).default(587),
    secure: z.boolean().default(false),
    username: text(200).default(''),
    password: text(400).default(''),
    signature_design: signatureSchema.nullable().optional(),
    from_name: text(120)
      .refine((value) => !/[\r\n]/.test(value), 'Use one line for the From name.')
      .default(''),
    from_email: emailAddress.default(''),
    reply_to: emailAddress.default(''),
    copy_to: emailAddress.default(''),
    signature: text(1000).default(''),
    daily_cap: z.number().int().min(DAILY_CAP_MIN).max(DAILY_CAP_MAX).optional(),
    warmup_started_on: z.string().max(10).nullable().optional(),
    dkim_selector: dkimSelectorSchema.optional().default(''),
  })
  .strict();

const updateMailboxSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    brand_id: z.number().int().positive().optional(),
    owner_id: z.number().int().positive().nullable().optional(),
    active: z.boolean().optional(),
    host: text(253).optional(),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    secure: z.boolean().optional(),
    username: text(200).optional(),
    password: text(400).optional(),
    clear_password: z.boolean().optional(),
    signature_design: signatureSchema.nullable().optional(),
    from_name: text(120)
      .refine((value) => !/[\r\n]/.test(value), 'Use one line for the From name.')
      .optional(),
    from_email: emailAddress.optional(),
    reply_to: emailAddress.optional(),
    copy_to: emailAddress.optional(),
    signature: text(1000).optional(),
    daily_cap: z.number().int().min(DAILY_CAP_MIN).max(DAILY_CAP_MAX).optional(),
    warmup_started_on: z.string().max(10).nullable().optional(),
    dkim_selector: dkimSelectorSchema.optional(),
  })
  .strict();

const checkDnsPreviewSchema = z
  .object({
    from_email: emailAddress,
    dkim_selector: dkimSelectorSchema.optional().default(''),
  })
  .strict();

const checkDnsMailboxSchema = z
  .object({
    dkim_selector: dkimSelectorSchema.optional(),
  })
  .strict();

function normalizeDnsState(value: string | null | undefined): DnsState {
  return value === 'pass' || value === 'fail' ? value : 'unknown';
}

const projectMailSchema = z
  .object({
    booking_link: webUrl.default(''),
    outreach_proof: text(3000).default(''),
  })
  .strict();

interface JoinedMailboxRow extends SignatureRow {
  id: number;
  project_id: number;
  project_name: string;
  project_archived_at: string | null;
  brand_id: number;
  brand_name: string;
  brand_colour: string;
  owner_id: number | null;
  owner_name: string | null;
  active: number;
  from_name: string;
  from_email: string;
  reply_to: string;
  copy_to: string;
  signature: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: number;
  smtp_username: string;
  smtp_password: string;
  imap_host: string;
  imap_username: string;
  imap_password: string;
  imap_folder: string;
  imap_enabled: number;
  imap_last_sync: string;
  imap_last_error: string;
  daily_cap: number;
  warmup_started_on: string;
  dkim_selector: string;
  spf_status: string;
  dkim_status: string;
  dmarc_status: string;
  dmarc_policy: string;
  dns_checked_at: string;
  paused_at: string | null;
  pause_reason: string;
  pause_detail: string;
  cooldown_until: string | null;
  restart_level: number | null;
  health_reset_at: string;
  revision: number;
}

const selectMailboxJoined = `
  SELECT
    m.id, m.project_id, p.name AS project_name, p.archived_at AS project_archived_at,
    m.brand_id, b.name AS brand_name, b.colour AS brand_colour,
    m.owner_id, a.name AS owner_name,
    m.active, m.from_name, m.from_email, m.reply_to, m.copy_to, m.signature, m.signature_design,m.signature_logo,
    m.smtp_host, m.smtp_port, m.smtp_secure, m.smtp_username, m.smtp_password,
    m.imap_host, m.imap_username, m.imap_password, m.imap_folder, m.imap_enabled,
    m.imap_last_sync, m.imap_last_error, m.daily_cap, m.warmup_started_on,
    m.dkim_selector, m.spf_status, m.dkim_status, m.dmarc_status, m.dmarc_policy, m.dns_checked_at,
    m.paused_at, m.pause_reason, m.pause_detail, m.cooldown_until, m.restart_level,
    m.health_reset_at, m.revision
  FROM mailboxes m
  JOIN projects p ON p.id=m.project_id
  JOIN brands b ON b.id=m.brand_id
  LEFT JOIN accounts a ON a.id=m.owner_id AND a.removed_at IS NULL
`;

export function installMailboxes(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    getProject: (db: DB, id: number, user: User) => Project;
    deliver: Send;
    mailbox: ReturnType<typeof createMailbox>;
    mailLimit: RequestHandler;
    dnsCheckLimit?: RequestHandler;
    resolveTxt?: ResolveTxt;
    single: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
    clock?: () => number;
  },
) {
  const { db, secrets, getProject, deliver, mailbox, mailLimit, single } = deps;
  const clock = deps.clock ?? Date.now;
  const resolveTxt = deps.resolveTxt ?? defaultResolveTxt;
  const dnsCheckLimit: RequestHandler = deps.dnsCheckLimit ?? ((_req, _res, next) => next());

  function serialize(
    row: JoinedMailboxRow,
    includeProjectName = false,
    ctx?: { policy: SendingPolicy; nowMs: number; sentCounts?: Map<number, number> },
  ): MailboxPublic {
    const policy = ctx?.policy ?? readSendingPolicy(db);
    const nowMs = ctx?.nowMs ?? clock();
    const sent = ctx?.sentCounts
      ? (ctx.sentCounts.get(row.id) ?? 0)
      : sentToday(db, row.id, nowMs, policy.timezone);
    const dailyCap = Number(row.daily_cap || policy.default_daily_cap);
    const warmupStartedOn = row.warmup_started_on || '';
    const effCap = effectiveCap(
      { daily_cap: dailyCap, warmup_started_on: warmupStartedOn, restart_level: row.restart_level },
      policy,
      nowMs,
    );
    const warmup = warmupState(warmupStartedOn, policy, nowMs);
    const shared_with = row.imap_host
      ? mailbox.sharedWith(row.id, row.project_id, row.imap_host, row.imap_username)
      : [];
    const base: MailboxPublic = {
      id: row.id,
      project_id: row.project_id,
      ...(includeProjectName
        ? { project_name: row.project_name, project_archived_at: row.project_archived_at }
        : {}),
      brand_id: row.brand_id,
      brand_name: row.brand_name,
      brand_colour: row.brand_colour,
      owner:
        row.owner_id !== null && row.owner_name ? { id: row.owner_id, name: row.owner_name } : null,
      active: Boolean(row.active),
      from_name: row.from_name,
      from_email: row.from_email,
      reply_to: row.reply_to,
      copy_to: row.copy_to,
      signature: row.signature,
      signature_design: designFromRow(row),
      host: row.smtp_host,
      port: Number(row.smtp_port || 587),
      secure: Boolean(row.smtp_secure),
      username: row.smtp_username,
      has_password: Boolean(row.smtp_password),
      configured: Boolean(row.smtp_host && row.from_email && row.smtp_password),
      daily_cap: dailyCap,
      effective_cap: effCap,
      sent_today: sent,
      warmup_started_on: warmupStartedOn || null,
      warmup,
      dns: {
        spf: normalizeDnsState(row.spf_status),
        dkim: normalizeDnsState(row.dkim_status),
        dmarc: normalizeDnsState(row.dmarc_status),
        dmarc_policy: row.dmarc_policy || '',
        dkim_selector: row.dkim_selector || '',
        checked_at: row.dns_checked_at || '',
      },
      bounce: mailboxBounceRate(db, row.id, nowMs, policy, row.health_reset_at || ''),
      cooldown_until: row.cooldown_until,
      restart: row.restart_level === null
        ? null
        : { percent: row.restart_level, detail: row.pause_detail },
      paused: row.paused_at
        ? {
            at: row.paused_at,
            reason: row.pause_reason || '',
            detail: row.pause_detail || '',
          }
        : null,
      ...(hasPostalAddress(row.signature) ? {} : { warning: missingPostalAddressWarning }),
      incoming: {
        host: row.imap_host,
        username: row.imap_username,
        folder: row.imap_folder || 'INBOX',
        enabled: Boolean(row.imap_enabled),
        has_password: Boolean(row.imap_password),
        last_sync: row.imap_last_sync,
        last_error: row.imap_last_error,
        shared_with,
      },
      revision: row.revision,
    };
    return base;
  }

  function readMailbox(
    projectId: number,
    mailboxId: number,
    includeProjectName = false,
  ): MailboxPublic {
    const row = db
      .prepare(selectMailboxJoined + ' WHERE m.id=? AND m.project_id=?')
      .get(mailboxId, projectId) as JoinedMailboxRow | undefined;
    if (!row) throw new HttpError(404, 'Mailbox not found.');
    return serialize(row, includeProjectName);
  }

  function assertBrand(brandId: number, allowArchivedId?: number) {
    const row = db.prepare('SELECT id, archived_at FROM brands WHERE id=?').get(brandId) as
      { id: number; archived_at: string | null } | undefined;
    if (!row || (row.archived_at !== null && row.id !== allowArchivedId)) {
      throw new HttpError(404, 'Brand not found.');
    }
  }

  function assertOwner(projectId: number, ownerId: number | null) {
    if (ownerId === null) return;
    const row = db
      .prepare(
        `SELECT a.id, a.role, (a.role='admin' OR EXISTS (
           SELECT 1 FROM project_members pm WHERE pm.project_id=? AND pm.account_id=a.id
         )) AS member
         FROM accounts a
         WHERE a.id=? AND a.active=1 AND a.removed_at IS NULL`,
      )
      .get(projectId, ownerId) as { id: number; role: string; member: number } | undefined;
    if (!row || !row.member) throw new HttpError(404, 'Owner is not a member of this project.');
    if (row.role === 'sales')
      throw new HttpError(400, 'Sales accounts cannot own a sending mailbox.');
  }

  function requireProjectMailboxRow(projectId: number, mailboxId: number) {
    const row = db
      .prepare('SELECT * FROM mailboxes WHERE id=? AND project_id=?')
      .get(mailboxId, projectId) as
      | {
          id: number;
          project_id: number;
          brand_id: number;
          owner_id: number | null;
          active: number;
          from_name: string;
          from_email: string;
          reply_to: string;
          copy_to: string;
          signature: string;
          smtp_host: string;
          smtp_port: number;
          smtp_secure: number;
          smtp_username: string;
          smtp_password: string;
          daily_cap: number;
          warmup_started_on: string;
          dkim_selector: string;
          spf_status: string;
          dkim_status: string;
          dmarc_status: string;
          dmarc_policy: string;
          dns_checked_at: string;
          paused_at: string | null;
          pause_reason: string;
          pause_detail: string;
          health_reset_at: string;
          revision: number;
        }
      | undefined;
    if (!row) throw new HttpError(404, 'Mailbox not found.');
    return row;
  }

  // Workspace-wide mailbox list (feeds Settings, Mailboxes). Manager only.
  app.get('/api/mailboxes', adminOnly, (_req, res) => {
    const policy = readSendingPolicy(db);
    const nowMs = clock();
    const sentCounts = sentTodayByMailbox(db, nowMs, policy.timezone);
    const rows = db
      .prepare(selectMailboxJoined + ' ORDER BY m.project_id ASC, m.id ASC')
      .all() as JoinedMailboxRow[];
    res.json({
      check: latestSendingCheck(db),
      items: rows.map((row) => serialize(row, true, { policy, nowMs, sentCounts })),
    });
  });

  // Only public-facing sender material is visible to project members.
  app.get('/api/projects/:projectId/signatures', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rows = db
      .prepare(
        "SELECT from_name,signature,signature_design,signature_logo FROM mailboxes WHERE project_id=? AND active=1 AND signature<>'' ORDER BY id",
      )
      .all(project.id) as (SignatureRow & { from_name: string; signature: string })[];
    res.set('Cache-Control', 'no-store').json(
      rows.map((row) => ({
        from_name: row.from_name,
        signature: row.signature,
        design: designFromRow(row),
      })),
    );
  });

  // Project-scoped mailbox routes: resolve membership BEFORE adminOnly so an unreachable project
  // always answers 404 (cannot probe project ids), and a reachable non-admin answers 403.
  const base = '/api/projects/:projectId/mailboxes';
  app.use(base, (req, _res, next) => {
    getProject(db, positiveId(req.params.projectId), req.user);
    next();
  });

  app.get(base, adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const policy = readSendingPolicy(db);
    const nowMs = clock();
    const sentCounts = sentTodayByMailbox(db, nowMs, policy.timezone);
    const rows = db
      .prepare(selectMailboxJoined + ' WHERE m.project_id=? ORDER BY m.id ASC')
      .all(project.id) as JoinedMailboxRow[];
    res.json({
      items: rows.map((row) => serialize(row, false, { policy, nowMs, sentCounts })),
    });
  });

  app.post(base, adminOnly, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = createMailboxSchema.parse(req.body);
    assertCanAdd(db, 'mailboxes');
    assertSenderAllowed(db, input.from_email ?? '');
    const policy = readSendingPolicy(db);
    const dailyCap = input.daily_cap ?? policy.default_daily_cap;
    const warmupStartedOn = validateWarmupStartDate(input.warmup_started_on, policy, clock());
    assertBrand(input.brand_id);
    assertOwner(project.id, input.owner_id);
    if (input.host) await assertMailHost(input.host, input.port);
    const fromEmail = input.from_email ? assertAddress(input.from_email, 'The sender address') : '';
    const replyTo = input.reply_to ? assertAddress(input.reply_to, 'The reply-to address') : '';
    const copyTo = input.copy_to ? assertAddress(input.copy_to, 'The copy address') : '';
    if (input.host && !fromEmail)
      throw new HttpError(400, 'A sender address is required — recipients must see who sent it.');

    const initialSelector = normalizeDkimSelector(input.dkim_selector);
    let dnsResult = {
      spf: 'unknown' as DnsState,
      dkim: 'unknown' as DnsState,
      dmarc: 'unknown' as DnsState,
      dmarc_policy: '',
      dkim_selector: initialSelector,
    };
    let dnsCheckedAt = '';
    if (fromEmail) {
      try {
        dnsResult = await checkSendingDns(domainFromEmail(fromEmail), initialSelector, resolveTxt);
        dnsCheckedAt = new Date(clock()).toISOString();
      } catch {
        dnsCheckedAt = new Date(clock()).toISOString();
      }
    }

    const createdId = db.transaction(() => {
      assertCanAdd(db, 'mailboxes');
      assertBrand(input.brand_id);
      assertOwner(project.id, input.owner_id);
      if (fromEmail) {
        const dup = db
          .prepare('SELECT 1 FROM mailboxes WHERE project_id=? AND lower(from_email)=lower(?)')
          .get(project.id, fromEmail);
        if (dup)
          throw new HttpError(
            409,
            'A mailbox with this sender address already exists on this project.',
          );
      }
      const encrypted = input.password ? secrets.encrypt(input.password) : '';
      const id = Number(
        db
          .prepare(
            `INSERT INTO mailboxes (
              project_id, brand_id, owner_id, active,
              from_name, from_email, reply_to, copy_to, signature,
              smtp_host, smtp_port, smtp_secure, smtp_username, smtp_password,
              daily_cap, warmup_started_on,
              dkim_selector, spf_status, dkim_status, dmarc_status, dmarc_policy, dns_checked_at,
              revision, created_at, created_by
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
          )
          .run(
            project.id,
            input.brand_id,
            input.owner_id,
            input.active ? 1 : 0,
            input.from_name || input.signature_design?.name || '',
            fromEmail,
            replyTo,
            copyTo,
            input.signature_design ? signatureText(input.signature_design) : input.signature,
            input.host,
            input.port,
            input.secure ? 1 : 0,
            input.username,
            encrypted,
            dailyCap,
            warmupStartedOn,
            dnsResult.dkim_selector,
            dnsResult.spf,
            dnsResult.dkim,
            dnsResult.dmarc,
            dnsResult.dmarc_policy,
            dnsCheckedAt,
            now(),
            req.user.name,
          ).lastInsertRowid,
      );
      if (input.signature_design) saveDesign(db, project.id, id, input.signature_design);
      audit(
        db,
        project.id,
        req.user.name,
        'mailbox.created',
        'Mailbox added: ' + (fromEmail || 'mailbox #' + id) + '.',
      );
      return id;
    })();
    res.status(201).json(readMailbox(project.id, createdId));
  });

  app.post(base + '/check-dns', adminOnly, dnsCheckLimit, async (req, res) => {
    getProject(db, positiveId(req.params.projectId), req.user);
    const input = checkDnsPreviewSchema.parse(req.body ?? {});
    const fromEmail = assertAddress(input.from_email, 'The sender address');
    const selector = normalizeDkimSelector(input.dkim_selector);
    const result = await checkSendingDns(domainFromEmail(fromEmail), selector, resolveTxt);
    res.json({ ...result, checked_at: new Date(clock()).toISOString() });
  });

  app.put(base + '/:mailboxId', adminOnly, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    const input = updateMailboxSchema.parse(req.body);
    const current = requireProjectMailboxRow(project.id, mailboxId);
    if (input.revision !== current.revision)
      throw new HttpError(409, 'Mailbox settings changed. Reload before saving.');

    const policy = readSendingPolicy(db);
    const nextBrandId = input.brand_id ?? current.brand_id;
    const nextOwnerId = input.owner_id !== undefined ? input.owner_id : current.owner_id;
    const nextActive = input.active !== undefined ? input.active : Boolean(current.active);
    const nextHost = input.host !== undefined ? input.host : current.smtp_host;
    const nextPort = input.port !== undefined ? input.port : Number(current.smtp_port || 587);
    const nextSecure = input.secure !== undefined ? input.secure : Boolean(current.smtp_secure);
    const nextUsername = input.username !== undefined ? input.username : current.smtp_username;
    const nextFromName = input.from_name !== undefined ? input.from_name : current.from_name;
    const nextFromEmailRaw = input.from_email !== undefined ? input.from_email : current.from_email;
    assertSenderAllowed(db, nextFromEmailRaw);
    const nextReplyToRaw = input.reply_to !== undefined ? input.reply_to : current.reply_to;
    const nextCopyToRaw = input.copy_to !== undefined ? input.copy_to : current.copy_to;
    const nextSignature = input.signature_design
      ? signatureText(input.signature_design)
      : (input.signature ?? current.signature);
    const nextDailyCap =
      input.daily_cap !== undefined
        ? input.daily_cap
        : Number(current.daily_cap || policy.default_daily_cap);
    const nextWarmupStartedOn =
      input.warmup_started_on !== undefined
        ? validateWarmupStartDate(input.warmup_started_on, policy, clock())
        : current.warmup_started_on || '';

    assertBrand(nextBrandId, current.brand_id);
    if (nextOwnerId !== current.owner_id) assertOwner(project.id, nextOwnerId);

    if (
      (nextHost.trim().toLowerCase() !== current.smtp_host.trim().toLowerCase() ||
        nextUsername !== current.smtp_username) &&
      Boolean(current.smtp_password) &&
      !input.password &&
      !input.clear_password
    )
      throw new HttpError(400, 'Enter a new password when changing the host or account.');

    if (nextHost && (input.host !== undefined || input.port !== undefined)) {
      await assertMailHost(nextHost, nextPort);
    }
    const fromEmail = nextFromEmailRaw ? assertAddress(nextFromEmailRaw, 'The sender address') : '';
    const replyTo = nextReplyToRaw ? assertAddress(nextReplyToRaw, 'The reply-to address') : '';
    const copyTo = nextCopyToRaw ? assertAddress(nextCopyToRaw, 'The copy address') : '';
    if (nextHost && !fromEmail)
      throw new HttpError(400, 'A sender address is required — recipients must see who sent it.');

    const nextSelectorInput =
      input.dkim_selector !== undefined
        ? normalizeDkimSelector(input.dkim_selector)
        : current.dkim_selector || '';
    const domainChanged = domainFromEmail(fromEmail) !== domainFromEmail(current.from_email);
    const selectorChanged = nextSelectorInput !== (current.dkim_selector || '');

    let nextDkimSelector = current.dkim_selector || '';
    let nextSpf = normalizeDnsState(current.spf_status);
    let nextDkim = normalizeDnsState(current.dkim_status);
    let nextDmarc = normalizeDnsState(current.dmarc_status);
    let nextDmarcPolicy = current.dmarc_policy || '';
    let nextDnsCheckedAt = current.dns_checked_at || '';

    if (domainChanged || selectorChanged) {
      if (fromEmail) {
        try {
          const checked = await checkSendingDns(
            domainFromEmail(fromEmail),
            nextSelectorInput,
            resolveTxt,
          );
          nextDkimSelector = checked.dkim_selector;
          nextSpf = checked.spf;
          nextDkim = checked.dkim;
          nextDmarc = checked.dmarc;
          nextDmarcPolicy = checked.dmarc_policy;
        } catch {
          nextDkimSelector = nextSelectorInput;
          nextSpf = 'unknown';
          nextDkim = 'unknown';
          nextDmarc = 'unknown';
          nextDmarcPolicy = '';
        }
        nextDnsCheckedAt = new Date(clock()).toISOString();
      } else {
        nextDkimSelector = nextSelectorInput;
        nextSpf = 'unknown';
        nextDkim = 'unknown';
        nextDmarc = 'unknown';
        nextDmarcPolicy = '';
        nextDnsCheckedAt = '';
      }
    }

    db.transaction(() => {
      const fresh = requireProjectMailboxRow(project.id, mailboxId);
      if (fresh.revision !== current.revision)
        throw new HttpError(409, 'Mailbox settings changed. Reload before saving.');
      assertBrand(nextBrandId, fresh.brand_id);
      if (nextOwnerId !== fresh.owner_id) assertOwner(project.id, nextOwnerId);
      if (fromEmail) {
        const dup = db
          .prepare(
            'SELECT 1 FROM mailboxes WHERE project_id=? AND id<>? AND lower(from_email)=lower(?)',
          )
          .get(project.id, mailboxId, fromEmail);
        if (dup)
          throw new HttpError(
            409,
            'A mailbox with this sender address already exists on this project.',
          );
      }
      const nextPassword = input.clear_password
        ? ''
        : input.password
          ? secrets.encrypt(input.password)
          : fresh.smtp_password;
      db.prepare(
        `UPDATE mailboxes
         SET brand_id=?, owner_id=?, active=?,
             from_name=?, from_email=?, reply_to=?, copy_to=?, signature=?,
             smtp_host=?, smtp_port=?, smtp_secure=?, smtp_username=?, smtp_password=?,
             daily_cap=?, warmup_started_on=?,
             dkim_selector=?, spf_status=?, dkim_status=?, dmarc_status=?, dmarc_policy=?, dns_checked_at=?,
             revision=revision+1
         WHERE id=? AND project_id=?`,
      ).run(
        nextBrandId,
        nextOwnerId,
        nextActive ? 1 : 0,
        nextFromName || input.signature_design?.name || '',
        fromEmail,
        replyTo,
        copyTo,
        nextSignature,
        nextHost,
        nextPort,
        nextSecure ? 1 : 0,
        nextUsername,
        nextPassword,
        nextDailyCap,
        nextWarmupStartedOn,
        nextDkimSelector,
        nextSpf,
        nextDkim,
        nextDmarc,
        nextDmarcPolicy,
        nextDnsCheckedAt,
        mailboxId,
        project.id,
      );
      if (
        input.signature_design !== undefined ||
        (input.signature !== undefined && input.signature !== current.signature)
      )
        saveDesign(db, project.id, mailboxId, input.signature_design ?? null);
      audit(
        db,
        project.id,
        req.user.name,
        'settings.email_updated',
        'Mailbox updated: ' + (fromEmail || 'mailbox #' + mailboxId) + '.',
      );
    })();
    res.json(readMailbox(project.id, mailboxId));
  });

  app.delete(base + '/:mailboxId', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    const current = requireProjectMailboxRow(project.id, mailboxId);
    if (mailbox.syncingMailbox(mailboxId))
      throw new HttpError(409, 'This mailbox is syncing right now. Retry in a moment.');
    db.transaction(() => {
      const hasHistory =
        db.prepare('SELECT 1 FROM email_messages WHERE mailbox_id=? LIMIT 1').get(mailboxId) ||
        db.prepare('SELECT 1 FROM incoming_messages WHERE mailbox_id=? LIMIT 1').get(mailboxId) ||
        db.prepare('SELECT 1 FROM email_bounces WHERE mailbox_id=? LIMIT 1').get(mailboxId);
      if (hasHistory) throw new HttpError(409, 'Switch it off instead; its history stays.');
      db.prepare('DELETE FROM mailbox_imap_cursors WHERE mailbox_id=?').run(mailboxId);
      db.prepare('DELETE FROM mailboxes WHERE id=? AND project_id=?').run(mailboxId, project.id);
      audit(
        db,
        project.id,
        req.user.name,
        'mailbox.deleted',
        'Mailbox deleted: ' + (current.from_email || 'mailbox #' + mailboxId) + '.',
      );
    })();
    res.json({ ok: true });
  });

  app.post(base + '/:mailboxId/test', adminOnly, mailLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    const config = getMailboxConfig(db, secrets, project.id, mailboxId);
    if (!config.configured) throw new HttpError(409, 'Save this mailbox with a password first.');
    await single('email-test:' + project.id + ':' + mailboxId, () =>
      deliver(config, {
        to: config.from_email,
        subject: 'IMT — mailbox test',
        ...mailboxTestBody(config, project.name),
        replyTo: config.reply_to || config.from_email,
      }),
    );
    audit(db, project.id, req.user.name, 'settings.email_tested', 'Test message sent.');
    res.json({ ok: true, sent_to: config.from_email });
  });

  app.post(base + '/:mailboxId/check-dns', adminOnly, dnsCheckLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    const current = requireProjectMailboxRow(project.id, mailboxId);
    const input = checkDnsMailboxSchema.parse(req.body ?? {});
    const selector =
      input.dkim_selector !== undefined
        ? normalizeDkimSelector(input.dkim_selector)
        : current.dkim_selector || '';
    const result = await checkSendingDns(domainFromEmail(current.from_email), selector, resolveTxt);
    const checkedAt = new Date(clock()).toISOString();
    db.prepare(
      `UPDATE mailboxes
       SET dkim_selector=?, spf_status=?, dkim_status=?, dmarc_status=?, dmarc_policy=?, dns_checked_at=?
       WHERE id=? AND project_id=?`,
    ).run(
      result.dkim_selector,
      result.spf,
      result.dkim,
      result.dmarc,
      result.dmarc_policy,
      checkedAt,
      mailboxId,
      project.id,
    );
    res.json({
      spf: result.spf,
      dkim: result.dkim,
      dmarc: result.dmarc,
      dmarc_policy: result.dmarc_policy,
      dkim_selector: result.dkim_selector,
      checked_at: checkedAt,
    });
  });

  app.post(base + '/:mailboxId/pause', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    const current = requireProjectMailboxRow(project.id, mailboxId);
    const when = new Date(clock()).toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE mailboxes
         SET paused_at=?, pause_reason='MANUAL', pause_detail='',
             cooldown_until=NULL, restart_level=NULL, restart_since=NULL
         WHERE id=? AND project_id=?`,
      ).run(when, mailboxId, project.id);
      audit(
        db,
        project.id,
        req.user.name,
        'mailbox.paused',
        'Mailbox paused: ' + (current.from_email || 'mailbox #' + mailboxId) + '.',
      );
    })();
    res.json(readMailbox(project.id, mailboxId));
  });

  app.post(base + '/:mailboxId/resume', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    const current = requireProjectMailboxRow(project.id, mailboxId);
    if (
      current.spf_status === 'fail' ||
      current.dkim_status === 'fail' ||
      current.dmarc_status === 'fail'
    ) {
      throw new HttpError(409, 'Fix the DNS record first.');
    }
    const when = new Date(clock()).toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE mailboxes
         SET paused_at=NULL, pause_reason='', pause_detail='', health_reset_at=?,
             cooldown_until=NULL, restart_level=NULL, restart_since=NULL
         WHERE id=? AND project_id=?`,
      ).run(when, mailboxId, project.id);
      audit(
        db,
        project.id,
        req.user.name,
        'mailbox.resumed',
        'Mailbox resumed: ' + (current.from_email || 'mailbox #' + mailboxId) + '.',
      );
    })();
    res.json(readMailbox(project.id, mailboxId));
  });

  app.get(base + '/:mailboxId/incoming', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    requireProjectMailboxRow(project.id, mailboxId);
    res.json(mailbox.publicSettingsForMailbox(mailboxId));
  });

  app.put(base + '/:mailboxId/incoming', adminOnly, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    requireProjectMailboxRow(project.id, mailboxId);
    res.json(await mailbox.updateIncomingSettings(project, mailboxId, req.body, req.user));
  });

  app.post(base + '/:mailboxId/sync', adminOnly, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const mailboxId = positiveId(req.params.mailboxId);
    requireProjectMailboxRow(project.id, mailboxId);
    if (!mailbox.isIncomingEnabled(mailboxId))
      throw new HttpError(409, 'Enable incoming mail for this mailbox first.');
    const result = await mailbox.syncMailbox(mailboxId);
    if (
      !db
        .prepare("SELECT 1 FROM accounts WHERE id=? AND active=1 AND role='admin'")
        .get(req.user.id)
    )
      throw new HttpError(403, 'Administrator access required.');
    res.json(result);
  });

  // Project-level email defaults (booking_link, outreach_proof) kept on project_mailboxes.
  const projectMailPath = '/api/projects/:projectId/mailbox/project';
  app.use(projectMailPath, (req, _res, next) => {
    getProject(db, positiveId(req.params.projectId), req.user);
    next();
  });
  app.get(projectMailPath, adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(getProjectMailSettings(db, project.id));
  });
  app.put(projectMailPath, adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = projectMailSchema.parse(req.body);
    if (input.booking_link) {
      const url = checkedUrl(input.booking_link);
      const host = url.hostname.replace(/\.$/, '');
      if (url.protocol !== 'https:' || !/^[^.]+\.[^.]+/.test(host))
        throw new HttpError(400, 'The booking link must be a public https:// URL.');
    }
    const saved = db.transaction(() => {
      const result = saveProjectMailSettings(db, project.id, input);
      audit(
        db,
        project.id,
        req.user.name,
        'settings.email_updated',
        'Project email defaults updated.',
      );
      return result;
    })();
    res.json(saved);
  });
}
