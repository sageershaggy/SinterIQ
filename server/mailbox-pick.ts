import type { Role } from '../shared/roles';
import type { DB, Secrets } from './database';
import {
  getProjectMailSettings,
  mailboxRowToSmtpConfig,
  type MailboxSmtpConfig,
  type SmtpConfig,
} from './email';
import {
  DailyCapReachedError,
  brandDailyLimitMessage,
  effectiveCap,
  mailboxDailyLimitMessage,
  readSendingPolicy,
  sentToday,
} from './sending-policy';
import { HttpError } from './validation';

interface PickCandidateRow {
  id: number;
  project_id: number;
  brand_id: number;
  owner_id: number | null;
  active: number;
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
  imap_enabled: number;
  imap_last_error: string;
  daily_cap: number;
  warmup_started_on: string;
  restart_level: number | null;
  paused_at: string | null;
  cooldown_until: string | null;
  spf_status: string;
  dkim_status: string;
  dmarc_status: string;
}

export interface PickMailboxInput {
  projectId: number;
  brandId: number;
  accountId: number;
  accountRole: Role;
  /** Internal only, after the composer verifies the exact prepared Sales video reply. */
  verifiedVideoReply?: boolean;
  kind: 'outreach' | 'reply';
  pinnedMailboxId?: number;
  nowMs: number;
}

export interface PickedMailbox {
  mailbox_id: number;
  config: MailboxSmtpConfig;
}

/**
 * A mailbox is usable when switched on, SMTP is configured (host, sender address and password),
 * its enabled inbox is not in error (so incoming replies can still stop sequences),
 * it is not paused, and none of its SPF/DKIM/DMARC checks are failing (`unknown` does not block).
 */
export function isMailboxUsable(
  row: Pick<
    PickCandidateRow,
    | 'active'
    | 'smtp_host'
    | 'from_email'
    | 'smtp_password'
    | 'imap_enabled'
    | 'imap_last_error'
    | 'paused_at'
    | 'cooldown_until'
    | 'spf_status'
    | 'dkim_status'
    | 'dmarc_status'
  >,
): boolean {
  return (
    Boolean(row.active) &&
    Boolean(row.smtp_host && row.from_email && row.smtp_password) &&
    !(Boolean(row.imap_enabled) && Boolean(row.imap_last_error)) &&
    row.paused_at === null &&
    row.cooldown_until === null &&
    row.spf_status !== 'fail' &&
    row.dkim_status !== 'fail' &&
    row.dmarc_status !== 'fail'
  );
}

function brandNameFor(db: DB, brandId: number): string {
  const row = db.prepare('SELECT name FROM brands WHERE id=?').get(brandId) as
    | { name: string }
    | undefined;
  return row?.name || 'this brand';
}

export function mailboxNotReadyMessage(brandName: string): string {
  return (
    'No mailbox for ' +
    brandName +
    ' is ready to send. An administrator can add or resume one under Settings, Mailboxes.'
  );
}

/**
 * The single place that decides which mailbox sends an email.
 *
 * Rules, in order:
 * 1. Usable = active=1, SMTP configured (host, from_email, password), and NOT (imap_enabled=1 AND imap_last_error<>'').
 * 2. pinnedMailboxId (an enrolled sequence or a reply) requires exactly that mailbox in this project, else 409.
 *    For outreach, a pinned mailbox at its effective cap answers 409; replies ignore the cap.
 * 3. Otherwise candidates are the project's usable mailboxes with brand_id = input.brandId. No cross-brand fallback.
 * 4. Tiers: (a) owner_id = accountId, (b) shared (owner_id IS NULL), (c) other people's only for admin.
 * 5. Rotation (for outreach): drop candidates with sent_today >= effective_cap, order remaining within a tier
 *    by sent_today / effective_cap ASC, id ASC. Replies skip the cap filter.
 */
export function pickMailbox(db: DB, secrets: Secrets, input: PickMailboxInput): PickedMailbox {
  if (input.accountRole === 'sales' && !input.verifiedVideoReply) {
    throw new HttpError(403, 'Sales cannot send email.');
  }

  const policy = readSendingPolicy(db);
  const selectCols = `id,project_id,brand_id,owner_id,active,
    smtp_host,smtp_port,smtp_secure,smtp_username,smtp_password,
    from_name,from_email,reply_to,copy_to,signature,imap_enabled,imap_last_error,
    daily_cap,warmup_started_on,restart_level,paused_at,cooldown_until,spf_status,dkim_status,dmarc_status`;

  if (input.pinnedMailboxId !== undefined) {
    const pinned = db
      .prepare(`SELECT ${selectCols} FROM mailboxes WHERE id=? AND project_id=?`)
      .get(input.pinnedMailboxId, input.projectId) as PickCandidateRow | undefined;
    if (!pinned || !isMailboxUsable(pinned)) {
      const name = brandNameFor(db, pinned?.brand_id ?? input.brandId);
      throw new HttpError(409, mailboxNotReadyMessage(name));
    }
    if (input.kind !== 'reply') {
      const cap = effectiveCap(pinned, policy, input.nowMs);
      const sent = sentToday(db, pinned.id, input.nowMs, policy.timezone);
      if (sent >= cap) {
        throw new DailyCapReachedError(mailboxDailyLimitMessage(cap));
      }
    }
    return {
      mailbox_id: pinned.id,
      config: mailboxRowToSmtpConfig(db, secrets, pinned),
    };
  }

  const hasAny = db
    .prepare('SELECT 1 FROM mailboxes WHERE project_id=? LIMIT 1')
    .get(input.projectId);
  if (!hasAny) {
    throw new HttpError(
      409,
      'This project has no mailbox yet. An administrator sets one up in the project Mailbox settings.',
    );
  }

  const brandRows = db
    .prepare(`SELECT ${selectCols} FROM mailboxes WHERE project_id=? AND brand_id=? ORDER BY id ASC`)
    .all(input.projectId, input.brandId) as PickCandidateRow[];

  const brandName = brandNameFor(db, input.brandId);
  if (brandRows.length === 0) {
    throw new HttpError(409, 'There is no mailbox for ' + brandName + ' yet.');
  }

  const usable = brandRows.filter(isMailboxUsable);
  const own = usable.filter((row) => row.owner_id === input.accountId);
  const shared = usable.filter((row) => row.owner_id === null);
  const others =
    input.accountRole === 'admin'
      ? usable.filter((row) => row.owner_id !== null && row.owner_id !== input.accountId)
      : [];

  const tiers = [own, shared, others];
  if (tiers.every((tier) => tier.length === 0)) {
    throw new HttpError(409, mailboxNotReadyMessage(brandName));
  }

  if (input.kind === 'reply') {
    for (const tier of tiers) {
      if (tier.length === 0) continue;
      const scored = tier.map((row) => {
        const cap = effectiveCap(row, policy, input.nowMs);
        const sent = sentToday(db, row.id, input.nowMs, policy.timezone);
        return { row, ratio: cap > 0 ? sent / cap : Number.POSITIVE_INFINITY };
      });
      scored.sort((a, b) => a.ratio - b.ratio || a.row.id - b.row.id);
      const chosen = scored[0].row;
      return {
        mailbox_id: chosen.id,
        config: mailboxRowToSmtpConfig(db, secrets, chosen),
      };
    }
  }

  for (const tier of tiers) {
    const withRoom = tier
      .map((row) => ({
        row,
        cap: effectiveCap(row, policy, input.nowMs),
        sent: sentToday(db, row.id, input.nowMs, policy.timezone),
      }))
      .filter((item) => item.sent < item.cap);
    if (withRoom.length === 0) continue;
    // Exact ratio comparison (sent_a / cap_a < sent_b / cap_b <=> sent_a * cap_b < sent_b * cap_a),
    // breaking ties by id ASC so mailboxes fill evenly without float rounding drift.
    withRoom.sort((a, b) => a.sent * b.cap - b.sent * a.cap || a.row.id - b.row.id);
    const chosen = withRoom[0].row;
    return {
      mailbox_id: chosen.id,
      config: mailboxRowToSmtpConfig(db, secrets, chosen),
    };
  }

  throw new DailyCapReachedError(brandDailyLimitMessage(brandName, policy.timezone));
}

/**
 * Preview/check helper: returns the picked mailbox config if one is ready, or a blank
 * unconfigured placeholder (never usable for sending) so draft previews and pre-setup checks
 * still render without calling `getEmailConfig`.
 */
export function tryPickMailboxForPreview(
  db: DB,
  secrets: Secrets,
  input: PickMailboxInput,
): { mailbox_id?: number; config: SmtpConfig } {
  try {
    return pickMailbox(db, secrets, input);
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      const defaults = getProjectMailSettings(db, input.projectId);
      return {
        config: {
          project_id: input.projectId,
          host: '',
          port: 587,
          secure: false,
          username: '',
          from_name: '',
          from_email: '',
          reply_to: '',
          copy_to: '',
          signature: '',
          booking_link: defaults.booking_link,
          outreach_proof: defaults.outreach_proof,
          configured: false,
          has_password: false,
          password: '',
        },
      };
    }
    throw error;
  }
}

/** True when the project has at least one usable mailbox with a copy address (funnel activation). */
export function hasUsableCopyMailbox(db: DB, projectId: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM mailboxes
         WHERE project_id=? AND active=1
           AND smtp_host<>'' AND from_email<>'' AND smtp_password<>''
           AND copy_to<>''
           AND NOT (imap_enabled=1 AND imap_last_error<>'')
           AND paused_at IS NULL AND cooldown_until IS NULL
           AND spf_status<>'fail' AND dkim_status<>'fail' AND dmarc_status<>'fail'
         LIMIT 1`,
      )
      .get(projectId),
  );
}

/** True when the project has at least one active configured sending mailbox. */
export function hasConfiguredMailbox(db: DB, projectId: number, mailboxId?: number | null): boolean {
  if (mailboxId != null) {
    return Boolean(
      db
        .prepare(
          `SELECT 1 FROM mailboxes
           WHERE project_id=? AND id=? AND active=1
             AND smtp_host<>'' AND from_email<>'' AND smtp_password<>''`,
        )
        .get(projectId, mailboxId),
    );
  }
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM mailboxes
         WHERE project_id=? AND active=1
           AND smtp_host<>'' AND from_email<>'' AND smtp_password<>''
         LIMIT 1`,
      )
      .get(projectId),
  );
}

/** Summary of a usable mailbox the caller can send from on this project (for batch AI drafts). */
export function summaryMailboxForCaller(
  db: DB,
  projectId: number,
  accountId: number,
  accountRole: Role,
): { configured: boolean; from_email: string; from_name: string } {
  if (accountRole === 'sales') return { configured: false, from_email: '', from_name: '' };
  const rows = db
    .prepare(
      `SELECT owner_id, active, smtp_host, from_email, from_name, smtp_password, imap_enabled, imap_last_error,
              paused_at, cooldown_until, spf_status, dkim_status, dmarc_status
       FROM mailboxes WHERE project_id=? ORDER BY id ASC`,
    )
    .all(projectId) as Array<{
    owner_id: number | null;
    active: number;
    smtp_host: string;
    from_email: string;
    from_name: string;
    smtp_password: string;
    imap_enabled: number;
    imap_last_error: string;
    paused_at: string | null;
    cooldown_until: string | null;
    spf_status: string;
    dkim_status: string;
    dmarc_status: string;
  }>;
  const usable = rows.filter(isMailboxUsable);
  const chosen =
    usable.find((r) => r.owner_id === accountId) ??
    usable.find((r) => r.owner_id === null) ??
    (accountRole === 'admin' ? usable[0] : undefined);
  return chosen
    ? { configured: true, from_email: chosen.from_email, from_name: chosen.from_name }
    : { configured: false, from_email: '', from_name: '' };
}
