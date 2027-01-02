import { addressProof, checkOnce, requireSendGate } from './send-gate';
export { assertCanContact, remainingSends } from './send-gate';
import { embedSignatureLogo } from './signature';
import { trackMessage, type TrackedMessage } from './email-tracking';
import { signatureText } from '../shared/signature';
import { recipientZone } from '../shared/send-later';
import { workspaceFooter } from './workspace-profile-schema';
import {
  firstEmailRules,
  firstEmailProblems,
  isFirstEmail,
  placeholderProblems,
} from './first-email-guards';
import crypto from 'node:crypto';
import type { Express } from 'express';
import { audit, hash, now, type DB } from './database';
import { isMailboxUsable } from './mailbox-pick';
import { assertStageOpen } from './gate';
import { advanceStage } from './stages';
import { assertBrandMailboxAndFix } from './brands';
import { assertAddress, RecipientRejected, type Send, type SmtpConfig } from './email';
import {
  DailyCapReachedError,
  effectiveCap,
  mailboxDailyLimitMessage,
  readSendingPolicy,
  sentToday,
} from './sending-policy';
import { emailDomain } from '../shared/contact-check';
import { HttpError } from './validation';
import { notifyLead } from './workspace';
import { primaryMailTo, recordBounce } from './bounces';
import { noMailMessage, type MailDomainCheck } from './mail-domain';

/** A stored file going out with a message; a cid makes it an inline image. */
export interface OutgoingFile {
  fileId: number;
  filename: string;
  content: Buffer;
  contentType: string;
  cid?: string;
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
export const recipientKey = (value: string) => assertAddress(value, 'Recipient').toLowerCase();

export type SuppressionSource = 'auto_reply' | 'person' | 'bounce' | 'import' | 'link';

export interface UnsubscribeOptions {
  recipient: string;
  reason: string;
  source: SuppressionSource;
  incomingMessageId?: number | null;
  projectId?: number;
  leadId?: number;
  notes?: string;
  actor?: string;
  notifyTitle?: string;
  notifyKind?: string;
  notifyAccountId?: number;
}

/**
 * Single recipient-specific unsubscribe operation shared by Inbox, the incoming mailbox (IMAP)
 * path, and the public unsubscribe link:
 * - Suppresses ONLY the verified recipient's address (never another contact at the company).
 * - Stops that address's active enrollments across all projects regardless of stop-on-reply.
 * - Stops the company's other active enrollments ONLY where stop-on-reply is enabled.
 * - Never rewrites completed or already-stopped enrollment history.
 */
export function applyUnsubscribe(
  db: DB,
  options: UnsubscribeOptions,
): { suppressed: boolean; recipient: string } {
  const recipient = recipientKey(options.recipient);
  const stamp = now();
  const enrollmentReason = options.notes || options.reason;
  const stopOnReplyClause = `AND EXISTS (SELECT 1 FROM funnels f WHERE f.id=funnel_enrollments.funnel_id
    AND f.project_id=funnel_enrollments.project_id AND f.stop_on_reply=1)`;

  return db.transaction(() => {
    const inserted =
      db
        .prepare(
          'INSERT OR IGNORE INTO email_suppressions (recipient,reason,created_at,source,incoming_message_id) VALUES (?,?,?,?,?)',
        )
        .run(recipient, options.reason, stamp, options.source, options.incomingMessageId ?? null)
        .changes > 0;

    // A person confirming an unsubscribe upgrades an automatic block to a person block so it can
    // no longer be undone via the auto-reply-only correction path.
    if (!inserted && options.source === 'person') {
      db.prepare(
        `UPDATE email_suppressions
         SET source='person', reason=?, incoming_message_id=COALESCE(?, incoming_message_id)
         WHERE recipient=? AND source='auto_reply'`,
      ).run(options.reason, options.incomingMessageId ?? null, recipient);
    }

    // Stop active enrollments for this address (and primary-contact enrollments that already
    // delivered to it via a custom To) across all projects regardless of stop_on_reply.
    db.prepare(
      `UPDATE funnel_enrollments
       SET status='UNSUBSCRIBED', stop_cause='OPTED_OUT', reason=?, updated_at=?
       WHERE status IN ('QUEUED','SENDING','BLOCKED') AND (
         recipient=?
         OR (contact_id IS NULL AND lead_id IN (${primaryMailTo("'SENDING','SENT','UNKNOWN'")}))
       )`,
    ).run(enrollmentReason, stamp, recipient, recipient);

    // Stop the company's other active enrollments only where stop-on-reply is enabled. Their own
    // email addresses stay unsuppressed, and completed/stopped history is never rewritten.
    if (options.projectId !== undefined && options.leadId !== undefined) {
      db.prepare(
        `UPDATE funnel_enrollments
         SET status='STOPPED', stop_cause='OPTED_OUT',
             reason='Someone at this company opted out, so the follow-ups stopped.', updated_at=?
         WHERE status IN ('QUEUED','SENDING','BLOCKED') AND recipient!=? AND (
           (project_id=? AND lead_id=?)
           OR lead_id IN (
             SELECT lead_id FROM email_deliveries
             WHERE recipient=? AND status IN ('SENDING','SENT','UNKNOWN')
           )
         ) ${stopOnReplyClause}`,
      ).run(stamp, recipient, options.projectId, options.leadId, recipient);
    } else {
      db.prepare(
        `UPDATE funnel_enrollments
         SET status='STOPPED', stop_cause='OPTED_OUT',
             reason='Someone at this company opted out, so the follow-ups stopped.', updated_at=?
         WHERE status IN ('QUEUED','SENDING','BLOCKED') AND recipient!=? AND lead_id IN (
           SELECT lead_id FROM email_deliveries
           WHERE recipient=? AND status IN ('SENDING','SENT','UNKNOWN')
         ) ${stopOnReplyClause}`,
      ).run(stamp, recipient, recipient);
    }

    // Mark leads as UNSUBSCRIBED only where this address is the lead's primary contact.
    db.prepare(
      "UPDATE leads SET outreach_status='UNSUBSCRIBED' WHERE lower(trim(contact_email))=?",
    ).run(recipient);

    // Avoid duplicating events/notifications when a second mailbox ingests the same reply.
    const shouldRecordLeadActivity =
      options.projectId !== undefined &&
      options.leadId !== undefined &&
      (options.source !== 'auto_reply' || inserted);

    if (shouldRecordLeadActivity) {
      const eventNotes = options.notes || options.reason;
      const actor = options.actor || 'System';
      db.prepare(
        "INSERT INTO outreach_events (project_id,lead_id,outcome,notes,created_by,created_at) VALUES (?,?,'UNSUBSCRIBED',?,?,?)",
      ).run(options.projectId, options.leadId, eventNotes, actor, stamp);
      audit(
        db,
        options.projectId!,
        actor,
        'lead.outreach_unsubscribed',
        'Lead #' + options.leadId + ': ' + eventNotes,
      );
      if (options.notifyTitle) {
        notifyLead(
          db,
          options.projectId!,
          options.leadId!,
          options.notifyKind ?? 'email',
          options.notifyTitle,
          options.notifyAccountId,
        );
      }
    }

    return { suppressed: inserted, recipient };
  })();
}

export function suppressRecipient(
  db: DB,
  recipient: string,
  reason: string,
  source: SuppressionSource = 'person',
) {
  applyUnsubscribe(db, { recipient, reason, source });
}

/**
 * Removes an address from workspace email suppression and records when it was removed (keyed by
 * address hash) so older historical replies synced later never silently re-suppress it.
 */
export function unsuppressRecipient(db: DB, rawRecipient: string, actor: string) {
  const recipient = recipientKey(rawRecipient);
  const stamp = now();
  db.transaction(() => {
    db.prepare('DELETE FROM email_suppressions WHERE recipient=?').run(recipient);
    db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)').run(
      'unsuppressed_at:' + hash(recipient),
      stamp,
    );
    audit(db, null, actor, 'outreach.suppression_removed', 'Removed email block.');
  })();
}

/**
 * Manager-only correction for an automatic reply block (`source='auto_reply'` only).
 * Never restarts stopped sequences and records both timestamp and Message-ID markers so a later
 * re-scan of an old or already-corrected message cannot re-block the address.
 */
export function removeAutoSuppression(
  db: DB,
  options: {
    rawRecipient: string;
    projectId: number;
    leadId: number;
    messageId: number;
    actor: string;
    actorId?: number | null;
  },
) {
  const recipient = recipientKey(options.rawRecipient);
  const stamp = now();
  return db.transaction(() => {
    const row = db
      .prepare('SELECT recipient, source, incoming_message_id FROM email_suppressions WHERE recipient=?')
      .get(recipient) as
      | { recipient: string; source: string; incoming_message_id: number | null }
      | undefined;
    if (!row) {
      throw new HttpError(404, 'No active email block exists for this address.');
    }
    if (row.source !== 'auto_reply') {
      throw new HttpError(409, 'Only automatic unsubscribe blocks can be removed here.');
    }
    db.prepare("DELETE FROM email_suppressions WHERE recipient=? AND source='auto_reply'").run(
      recipient,
    );
    db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)').run(
      'unsuppressed_at:' + hash(recipient),
      stamp,
    );
    const msgIds = new Set<number>([options.messageId]);
    if (row.incoming_message_id) msgIds.add(row.incoming_message_id);
    for (const mid of msgIds) {
      const m = db
        .prepare('SELECT internet_message_id FROM incoming_messages WHERE id=?')
        .get(mid) as { internet_message_id: string } | undefined;
      if (m?.internet_message_id) {
        db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)').run(
          'unsuppressed_msg:' + hash(m.internet_message_id + '|' + recipient),
          stamp,
        );
      }
    }
    db.prepare(
      `UPDATE incoming_messages
       SET reply_category='', reply_summary='Automatic unsubscribe block removed by Manager.'
       WHERE id=? AND project_id=? AND lead_id=? AND reply_category='UNSUBSCRIBE' AND reply_category_by IS NULL`,
    ).run(options.messageId, options.projectId, options.leadId);
    // Restore primary contact status without restarting any stopped sequences.
    db.prepare(
      `UPDATE leads
       SET outreach_status='REPLIED'
       WHERE project_id=? AND id=? AND lower(trim(contact_email))=? AND outreach_status='UNSUBSCRIBED'`,
    ).run(options.projectId, options.leadId, recipient);
    audit(
      db,
      options.projectId,
      options.actor,
      'outreach.suppression_removed',
      `Removed automatic email block for lead #${options.leadId} (message #${options.messageId}).`,
      options.actorId ?? undefined,
    );
    return { ok: true, removed: true };
  })();
}

/** Only an explicit reversal for this address can override a received opt-out. */
export function isHistoricalUnsubscribe(
  db: DB,
  options: {
    fromEmail: string;
    receivedAt: string;
    internetMessageId?: string;
  },
): boolean {
  let recipient: string;
  try {
    recipient = recipientKey(options.fromEmail);
  } catch {
    // A malformed sender must not abort a mailbox sync; it has no reversal on record.
    recipient = options.fromEmail.trim().toLowerCase();
  }
  if (
    options.internetMessageId &&
    db
      .prepare('SELECT 1 FROM meta WHERE key=?')
      .get('unsuppressed_msg:' + hash(options.internetMessageId + '|' + recipient))
  )
    return true;
  const removed = db
    .prepare('SELECT value FROM meta WHERE key=?')
    .get('unsuppressed_at:' + hash(recipient)) as { value: string } | undefined;
  return !!removed && removed.value >= options.receivedAt;
}

/** Check both archive flags inside the transaction for a team-recorded outcome. */
export function outreachEventLead(db: DB, projectId: number, leadId: number) {
  const lead = db
    .prepare(
      `SELECT l.contact_email, l.archived_at, p.archived_at AS project_archived_at
       FROM leads l JOIN projects p ON p.id=l.project_id WHERE l.id=? AND l.project_id=?`,
    )
    .get(leadId, projectId) as
    | { contact_email: string; archived_at: string | null; project_archived_at: string | null }
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');
  if (lead.project_archived_at) throw new HttpError(409, 'This project is archived.');
  if (lead.archived_at) throw new HttpError(409, 'This company is archived.');
  return lead;
}

/**
 * Shared unsubscribe suppression path used both when a person marks a reply UNSUBSCRIBE in Inbox
 * and when an incoming reply matches the clear unsubscribe heuristic on sync.
 */
export function applyReplyUnsubscribe(
  db: DB,
  options: {
    projectId: number;
    leadId: number;
    fromEmail: string;
    notes: string;
    reason: string;
    actor: string;
    source: 'auto_reply' | 'person';
    incomingMessageId?: number | null;
    notifyTitle?: string;
    notifyKind?: string;
    notifyAccountId?: number;
  },
) {
  // An opt-out is always honored, even after archiving and whoever records it.
  if (
    !db.prepare('SELECT 1 FROM leads WHERE id=? AND project_id=?')
      .get(options.leadId, options.projectId)
  ) {
    throw new HttpError(404, 'Lead not found in this project.');
  }

  return applyUnsubscribe(db, {
    recipient: options.fromEmail,
    reason: options.reason,
    source: options.source,
    incomingMessageId: options.incomingMessageId ?? null,
    projectId: options.projectId,
    leadId: options.leadId,
    notes: options.notes,
    actor: options.actor,
    notifyTitle: options.notifyTitle,
    notifyKind: options.notifyKind,
    notifyAccountId: options.notifyAccountId,
  });
}

// Workers skip the whole project before claiming a slot. Check again at transport.
export const inboxHealthySql = (project: 's.project_id' | 'e.project_id' | '?') =>
  `NOT EXISTS (SELECT 1 FROM mailboxes m WHERE m.project_id=${project}
    AND m.imap_enabled=1 AND m.imap_last_error<>'')`;

// Only a proven pre-transport refusal can release an automatic delivery key.
export class DeliveryHold extends HttpError {
  constructor(
    message: string,
    readonly resumeAt?: number,
  ) {
    super(409, message);
  }
}

export function assertOutreachAllowed(db: DB, projectId: number, leadId: number) {
  assertStageOpen(db, projectId, leadId);
  if (db.prepare('SELECT 1 FROM leads WHERE project_id=? AND id=? AND outreach_hold IS NOT NULL').get(projectId, leadId))
    throw new DeliveryHold('New check disagrees. Review before more outreach.');
}

export function outreachFooterText(
  config: SmtpConfig,
  shortSignature: boolean,
  workspaceLines: string[],
  sender: string,
  unsubscribeUrl: string,
) {
  const signature = config.signatureDesign
    ? signatureText(config.signatureDesign, shortSignature)
    : config.signature;
  return (
    '\n\n' +
    (signature ? signature + '\n' : '') +
    workspaceLines.map((line) => line + '\n').join('') +
    config.from_name + ' <' + sender + '>\n' +
    (unsubscribeUrl ? 'Unsubscribe: ' + unsubscribeUrl : 'Reply with "unsubscribe" to stop further emails.')
  );
}

/** Shared MIME content before tracking or recipient-specific headers are added. */
export function formatDelivery(
  options: { config: SmtpConfig; html: string; text: string; files?: OutgoingFile[] },
  shortSignature: boolean,
  workspaceLines: string[],
  unsubscribeUrl: string,
) {
  const sender = assertAddress(options.config.from_email, 'Sender');
  const replyTo = assertAddress(options.config.reply_to || sender, 'Reply-to');
  const design = options.config.signatureDesign;
  const footer = outreachFooterText(
    options.config,
    shortSignature,
    workspaceLines,
    sender,
    unsubscribeUrl,
  );
  const footerHtml =
    '<p style="font:12px sans-serif;color:#59644f;padding:16px">' +
    workspaceLines.map((line) => escapeHtml(line) + '<br>').join('') +
    escapeHtml(options.config.from_name) +
    ' &lt;' +
    escapeHtml(sender) +
    '&gt; · ' +
    (unsubscribeUrl
      ? '<a href="' + escapeHtml(unsubscribeUrl) + '">Unsubscribe</a>'
      : 'Reply with “unsubscribe” to stop further emails.') +
    '</p>';
  const rendered = options.html.replace('<!--outreach-signature-->', '');
  const html = rendered.includes('<!--outreach-footer-->')
    ? rendered.replace('<!--outreach-footer-->', footerHtml)
    : rendered.includes('</body>')
      ? rendered.replace('</body>', footerHtml + '</body>')
      : rendered + footerHtml;
  const attachments = (options.files ?? []).map(({ filename, content, contentType, cid }) => ({
    filename,
    content,
    contentType,
    cid,
  }));
  return {
    outgoing: embedSignatureLogo(html, shortSignature ? null : design, attachments),
    text: options.text + footer,
    replyTo,
  };
}
export function createOutreach(
  db: DB,
  deliver: Send,
  publicOrigin: string,
  clock: () => number = Date.now,
  imageSnapshot?: (projectId:number,leadId:number)=>string,
  mailDomain: MailDomainCheck = async () => 'unknown',
) {
  function recover(time = clock(), startup = false) {
    // An archive stops dispatch, but a crashed worker still holds workspace-wide
    // recipient locks. Settle claims without restoring drafts or starting follow-ups.
    const cutoff = startup ? Number.MAX_SAFE_INTEGER : time - 10 * 60_000;
    const stale = startup ? '9999-12-31' : new Date(cutoff).toISOString();
    const stamp = new Date(time).toISOString();
    const reason = 'Delivery interrupted; check the mailbox before contacting again.';
    db.transaction(() => {
      db.prepare(
        `UPDATE email_messages AS m SET error=? FROM email_deliveries d
        WHERE d.message_id=m.id AND d.project_id=m.project_id AND d.lead_id=m.lead_id
          AND d.status='SENDING' AND d.started_at<?`,
      ).run(reason, cutoff);
      db.prepare(
        `UPDATE email_deliveries SET status='UNKNOWN',error=?
        WHERE status='SENDING' AND started_at<?`,
      ).run(reason, cutoff);
      db.prepare(
        `UPDATE scheduled_emails AS s SET
          status=CASE WHEN d.status='SENT' THEN 'SENT' ELSE 'BLOCKED' END,
          sent_message_id=CASE WHEN d.status='SENT' THEN d.message_id END,
          blocked_reason=CASE WHEN d.status='SENT' THEN '' ELSE ? END,updated_at=?
        FROM email_deliveries d WHERE s.status='SENDING' AND s.updated_at<?
          AND d.project_id=s.project_id AND d.lead_id=s.lead_id
          AND d.delivery_key='scheduled:'||s.id AND d.status IN ('SENT','UNKNOWN')`,
      ).run(reason, stamp, stale);
      // Active, pre-transport claims still use Send Later's normal draft recovery.
      db.prepare(
        `UPDATE scheduled_emails AS s SET status='BLOCKED',blocked_reason=?,updated_at=?
        WHERE status='SENDING' AND updated_at<?
          AND EXISTS (SELECT 1 FROM projects p WHERE p.id=s.project_id AND p.archived_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.project_id=s.project_id
            AND d.lead_id=s.lead_id AND d.delivery_key='scheduled:'||s.id AND d.status='SENDING')`,
      ).run(reason, stamp, stale);
      db.prepare(
        `UPDATE funnel_enrollments AS e SET status='BLOCKED',reason=?,updated_at=?
        WHERE status='SENDING' AND updated_at<?
          AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.project_id=e.project_id
            AND d.lead_id=e.lead_id AND d.delivery_key='funnel:'||e.id||':'||e.next_step AND d.status='SENDING')`,
      ).run(reason, stamp, stale);
    }).immediate();
  }

  async function send(options: {
    projectId: number;
    leadId: number;
    actor: string;
    sentByAccountId?: number | null;
    /** The researched contact this message is for, when it is not the primary contact. */
    contactId?: number | null;
    kind?: 'outreach' | 'reply';
    actorId?: number | null;
    config: SmtpConfig;
    to: string;
    subject: string;
    text: string;
    html: string;
    deliveryKey?: string;
    draftHash?: string | null;
    templateId?: number | null;
    templateRevision?: number | null;
    recipientZone?: string;
    beforeSend?: () => void;
    inReplyTo?: string;
    replyId?: number | null;
    approval?: string | null;
    shortSignature?: boolean;
    files?: OutgoingFile[];
    nowMs?: number;
    /**
     * A sequence's own "Count opens" choice. Other mail follows the project setting. A first
     * message sent by hand has enrollment 0 until startCampaign enrolls the company.
     */
    sequenceOpens?: { enabled: boolean; enrollmentId: number; step: number };
  }) {
    const recipient = recipientKey(options.to);
    const key = options.deliveryKey || crypto.randomUUID();
    const mailKind = options.kind ?? 'outreach';
    const sentByAccountId = options.sentByAccountId ?? null;
    const mailboxId = options.config.mailbox_id ?? null;
    const sendNowMs = options.nowMs ?? clock();
    const internetMessageId =
      '<' +
      crypto.randomUUID() +
      '@' +
      (options.config.from_email.split('@')[1] || 'innovista.invalid') +
      '>';
    const subject = options.subject.replace(/[\r\n]+/g, ' ').trim();
    if (!subject || subject.length > 400)
      throw new HttpError(400, 'Use a subject of 1–400 characters.');
    // from_email is recorded so history still says who sent it after a project's mailbox changes.
    const record = db.prepare(`INSERT INTO email_messages
      (project_id,lead_id,to_email,subject,body,status,error,created_by_id,created_by,created_at,from_email,mailbox_id,sent_by_account_id,kind,recipient_zone,template_id,template_revision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    let pendingMessageId: number | undefined;
    const log = (status: 'SENT' | 'FAILED', error = '') => {
      if (
        status === 'FAILED' &&
        error !== 'Delivery pending; mailbox acceptance is not yet confirmed.'
      )
        notifyLead(
          db,
          options.projectId,
          options.leadId,
          'email',
          'Email needs attention: ' + subject,
        );
      if (pendingMessageId !== undefined) {
        db.prepare(
          'UPDATE email_messages SET status=?,error=? WHERE id=? AND project_id=? AND lead_id=?',
        ).run(status, error, pendingMessageId, options.projectId, options.leadId);
        return pendingMessageId;
      }
      return Number(
        record.run(
          options.projectId,
          options.leadId,
          recipient,
          subject,
          options.text,
          status,
          error,
          options.actorId ?? null,
          options.actor,
          new Date(clock()).toISOString(),
          options.config.from_email,
          mailboxId,
          sentByAccountId,
          mailKind,
          options.recipientZone ||
            recipientZone(
              (db
                .prepare('SELECT country FROM leads WHERE project_id=? AND id=?')
                .pluck()
                .get(options.projectId, options.leadId) as string) || '',
            ),
          options.templateId ?? null,
          options.templateRevision ?? null,
        ).lastInsertRowid,
      );
    };
    let reservedSlot: number | undefined;
    function verifyDelivery(reservedKey: string | null = null) {
      // Each caller reloads the actor and verifies access and its own message snapshot.
      options.beforeSend?.();
      const state = db
        .prepare(
          `SELECT p.archived_at project_archive,l.archived_at lead_archive
        FROM projects p JOIN leads l ON l.project_id=p.id WHERE p.id=? AND l.id=?`,
        )
        .get(options.projectId, options.leadId) as
        { project_archive: string | null; lead_archive: string | null } | undefined;
      if (!state || state.project_archive)
        throw new HttpError(409, 'This project is archived or unavailable.');
      if (state.lead_archive)
        throw new HttpError(409, 'This company is archived. Restore it before emailing it.');
      if (!db.prepare('SELECT 1 WHERE ' + inboxHealthySql('?')).get(options.projectId))
        throw new DeliveryHold(
          'An inbox in this project is failing. Wait for inbox sync to recover.',
        );

      assertOutreachAllowed(db, options.projectId, options.leadId);
      if ((mailKind === 'reply') !== !!options.replyId)
        throw new HttpError(409, 'Select the original incoming message.');
      requireSendGate(db, {
        ...options,
        subject,
        approval: options.approval ?? null,
        reservedKey,
        first: shortSignature,
      });
      const mailboxRow = db
        .prepare(
          `SELECT id, revision, brand_id, owner_id, active, daily_cap, warmup_started_on, restart_level,
        smtp_host, smtp_password, from_email, imap_enabled, imap_last_error, paused_at, cooldown_until,
        spf_status, dkim_status, dmarc_status FROM mailboxes WHERE id=? AND project_id=?`,
        )
        .get(mailboxId, options.projectId) as
        | (Parameters<typeof isMailboxUsable>[0] &
            Parameters<typeof effectiveCap>[0] & {
              id: number;
              revision: number;
              brand_id: number;
              owner_id: number | null;
            })
        | undefined;
      if (!mailboxRow || !isMailboxUsable(mailboxRow))
        throw new HttpError(409, 'Mailbox no longer available.');
      if (mailKind === 'outreach') {
        const policy = readSendingPolicy(db);
        const cap = effectiveCap(mailboxRow, policy, sendNowMs);
        // Reserve in order. A later reply cannot take an already reserved slot.
        reservedSlot ??= sentToday(db, mailboxRow.id, sendNowMs, policy.timezone) + 1;
        if (reservedSlot > cap) {
          throw new DailyCapReachedError(mailboxDailyLimitMessage(cap));
        }
      }
      return mailboxRow;
    }

    let plainTextOnly = false;
    let shortSignature = false;
    let workspaceLines: string[] = [];
    let deliveryId: number;
    let mailboxRevision: number;
    let mailboxOwner: number | null;
    let mailboxBrandId: number | undefined;
    // 1 or 0: whether the address is saved on the company. Undefined once the company is gone.
    const addressSaved = db
      .prepare(
        `SELECT lower(trim(l.contact_email))=@recipient OR lower(trim(l.company_email))=@recipient
          OR EXISTS (SELECT 1 FROM lead_contacts c WHERE c.project_id=l.project_id AND c.lead_id=l.id
            AND lower(trim(c.email))=@recipient)
        FROM leads l WHERE l.project_id=@project AND l.id=@lead`,
      )
      .pluck();
    const saved = () =>
      addressSaved.get({ recipient, project: options.projectId, lead: options.leadId }) as
        number | undefined;
    const savedBefore = saved();
    // Asked before anything is reserved, so a refusal costs no send, brand or delivery key.
    const domain = await mailDomain(emailDomain(recipient));
    try {
      const reservation = db.transaction(() => {
        if (db.prepare('SELECT 1 FROM email_deliveries WHERE delivery_key=?').get(key))
          throw new HttpError(
            409,
            'This message already has a delivery attempt. Check its history.',
          );
        // Decide once, before the reservation itself counts as a prior delivery.
        const first = isFirstEmail(db, options.projectId, options.leadId);
        shortSignature = first || !!options.shortSignature;
        const mailboxRow = verifyDelivery();
        // After the gate, so its answer cannot be used to ask about any address.
        const digest = mailKind === 'outreach'
          ? checkOnce(db, options.projectId, recipient, { ...options, subject }, sendNowMs)
          : null;
        // Not a bounce and not a suppression: DNS can be repaired, and the next try asks again.
        if (domain === 'none') throw new HttpError(409, noMailMessage(recipient));
        const rules = first ? firstEmailRules(db, options.projectId) : undefined;
        plainTextOnly = rules?.first_email_plain_text ?? false;
        workspaceLines = workspaceFooter(db, options.config.signature || '');
        if (workspaceLines.length) {
          const text = workspaceLines.join('\n');
          const problems = rules
            ? firstEmailProblems({ subject: '', text: options.text + '\n' + text, html: null,
                attachments: 0, inline_images: 0, designed: false }, { rules })
            : placeholderProblems({ subject: '', text, html: null });
          // The footer is fixed workspace text the writer neither sees nor can shorten in the
          // composer, so only the written body counts toward the first email's word limit. The
          // body is checked again here because the limit may have changed since it was written.
          const bodyTooLong = rules
            ? firstEmailProblems({ subject: '', text: options.text, html: null,
                attachments: 0, inline_images: 0, designed: false }, { rules })
                .find((item) => item.code === 'TOO_LONG')
            : undefined;
          const problem =
            bodyTooLong ??
            problems.find((item) => item.severity === 'error' && item.code !== 'TOO_LONG');
          if (problem) throw new HttpError(409, problem.message);
        }
        verifyFiles(options, mailboxId, recipient);
        if (!options.config.configured)
          throw new HttpError(
            409,
            'This project has no mailbox configured. Ask an administrator to configure it.',
          );
        // Every send passes through here, so this is the one place worth asserting that the
        // mailbox belongs to the project being sent for: a threading mistake upstream would
        // otherwise send one project's mail from another project's address.
        if (options.config.project_id !== options.projectId)
          throw new HttpError(500, 'The mailbox does not belong to this project.');
        assertAddress(options.config.from_email, 'Sender');
        assertAddress(options.config.reply_to || options.config.from_email, 'Reply-to');
        if (options.config.copy_to) assertAddress(options.config.copy_to, 'Copy address');
        if (
          db
            .prepare("SELECT 1 FROM email_deliveries WHERE recipient=? AND status='SENDING'")
            .get(recipient)
        )
          throw new HttpError(409, 'A message is already being sent to this recipient.');
        assertBrandMailboxAndFix(
          db,
          options.projectId,
          options.leadId,
          mailboxRow.brand_id,
          mailKind,
        );
        const company = db.prepare('SELECT project_id,id,website FROM leads WHERE project_id=? AND id=?')
          .get(options.projectId, options.leadId) as Parameters<typeof addressProof>[1];
        const confirmed = !!addressProof(db, company)(recipient);
        const id = Number(
          db
            .prepare(
              `INSERT INTO email_deliveries
          (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id,contact_id,reply_to_message_id,
           message_hash,draft_hash,address_confirmed) VALUES (?,?,?,?,'SENDING',?,?,?,?,?,?,?)`,
            )
            .run(key, options.projectId, options.leadId, recipient, sendNowMs, mailboxRow.id,
              options.contactId ?? null, options.replyId ?? null, digest, options.draftHash ?? null,
              Number(confirmed))
            .lastInsertRowid,
        );
        const messageId = log(
          'FAILED',
          'Delivery pending; mailbox acceptance is not yet confirmed.',
        );
        db.prepare('UPDATE email_deliveries SET message_id=? WHERE id=?').run(messageId, id);
        // The history shows what a message carried, whether or not it was accepted.
        const attach = db.prepare(
          'INSERT OR IGNORE INTO email_message_files (message_id,file_id,disposition) VALUES (?,?,?)',
        );
        for (const file of options.files || [])
          attach.run(messageId, file.fileId, file.cid ? 'inline' : 'attachment');
        return {
          id,
          messageId,
          brandId: mailboxRow.brand_id,
          revision: mailboxRow.revision,
          owner: mailboxRow.owner_id,
        };
      }).immediate();
      deliveryId = reservation.id;
      pendingMessageId = reservation.messageId;
      mailboxBrandId = reservation.brandId;
      mailboxRevision = reservation.revision;
      mailboxOwner = reservation.owner;
      db.prepare(
        'UPDATE email_messages SET internet_message_id=? WHERE project_id=? AND lead_id=? AND id=?',
      ).run(internetMessageId, options.projectId, options.leadId, pendingMessageId);
    } catch (error) {
      // Idempotency conflicts should not duplicate history, and an address erased during the
      // domain check must not be written back.
      if (
        // Waiting for a later slot is not a failure.
        !(error instanceof DeliveryHold && error.resumeAt) &&
        saved() === savedBefore &&
        !db.prepare('SELECT 1 FROM email_deliveries WHERE delivery_key=?').get(key)
      )
        log('FAILED', error instanceof HttpError ? error.message : 'Delivery blocked.');
      throw error;
    }
    const token = crypto.randomBytes(32).toString('hex');
    const unsubscribeUrl = publicOrigin ? publicOrigin + '/unsubscribe/' + token : '';
    if (unsubscribeUrl)
      db.prepare('INSERT INTO unsubscribe_tokens VALUES (?,?)').run(hash(token), recipient);
    let tracked: TrackedMessage | undefined;
    let copyRefused = false;
    try {
      const { outgoing, text, replyTo } = formatDelivery(
        options, shortSignature, workspaceLines, unsubscribeUrl,
      );
      // Last step before the mail server: only the HTML that leaves carries counting addresses.
      if (!plainTextOnly && pendingMessageId !== undefined)
        tracked = trackMessage(db, {
          publicOrigin,
          projectId: options.projectId,
          leadId: options.leadId,
          messageId: pendingMessageId,
          html: outgoing.html,
          nowMs: clock(),
          sequence: options.sequenceOpens,
        });
      const sent = await deliver(options.config, {
        to: recipient,
        subject,
        text,
        messageId: internetMessageId,
        inReplyTo: options.inReplyTo,
        ...outgoing,
        html: tracked?.html ?? outgoing.html,
        plainTextOnly,
        replyTo,
        bcc: options.config.copy_to
          ? assertAddress(options.config.copy_to, 'Copy address')
          : undefined,
        unsubscribeUrl: unsubscribeUrl || undefined,
        beforeSend: () => {
          const mailbox = verifyDelivery(key);
          if (
            mailbox.owner_id !== mailboxOwner ||
            mailbox.revision !== mailboxRevision ||
            mailbox.brand_id !== mailboxBrandId
          )
            throw new HttpError(409, 'Mailbox changed before delivery.');
          // A wrong logo may have been removed from the company image in the meantime.
          for (const file of options.files || [])
            if (
              db
                .prepare(
                  `SELECT 1 FROM email_files f WHERE f.project_id=? AND f.id=? AND f.generated=1 AND NOT EXISTS (
                    SELECT 1 FROM company_images i WHERE i.project_id=f.project_id AND i.file_id=f.id AND i.superseded_at IS NULL)`,
                )
                .get(options.projectId, file.fileId)
            )
              throw new HttpError(409, 'That image is outdated or was made for another company.');
        },
      });
      copyRefused = !!sent?.copyRefused;
      tracked?.accepted(clock());
    } catch (error) {
      if (error instanceof HttpError && error.status < 500) {
        tracked?.discard();
        const messageId = log('FAILED', error.message);
        db.prepare(
          "UPDATE email_deliveries SET status='BLOCKED',message_id=?,error=?,delivery_key=? WHERE id=?",
        ).run(
          messageId,
          error.message,
          error instanceof DeliveryHold || error instanceof DailyCapReachedError
            ? key + ':held:' + deliveryId
            : key,
          deliveryId,
        );
        // A permanent refusal of the address is a bounce: stop its sequences and suppress it.
        if (error instanceof RecipientRejected && error.recipient.toLowerCase() === recipient)
          recordBounce(
            db,
            {
              recipient,
              projectId: options.projectId,
              leadId: options.leadId,
              mailboxId,
              source: 'SMTP',
              status: String(error.responseCode),
            },
            sendNowMs,
          );
        throw error;
      }
      // An SMTP connection failure can occur after acceptance. Count it conservatively.
      const messageId = log(
        'FAILED',
        'Delivery could not be confirmed. Check the mailbox; it will not be retried automatically.',
      );
      db.prepare(
        "UPDATE email_deliveries SET status='UNKNOWN',message_id=?,error=? WHERE id=?",
      ).run(messageId, 'Delivery could not be confirmed.', deliveryId);
      throw new HttpError(
        502,
        'Delivery could not be confirmed. Check the mailbox before contacting again.',
      );
    }
    return db.transaction(() => {
      const id = log('SENT');
      notifyLead(
        db,
        options.projectId,
        options.leadId,
        'email',
        // Everyone on the project reads this, and only Managers may see the copy address.
        (copyRefused ? 'Email sent, but the copy address refused its copy: ' : 'Email sent: ') +
          options.subject,
      );
      db.prepare("UPDATE email_deliveries SET status='SENT',message_id=? WHERE id=?").run(
        id,
        deliveryId,
      );
      db.prepare(
        `UPDATE leads SET outreach_status=CASE WHEN outreach_status='NOT_CONTACTED' THEN 'CONTACTED' ELSE outreach_status END
        WHERE id=? AND project_id=?`,
      ).run(options.leadId, options.projectId);
      if (mailboxBrandId !== undefined) {
        db.prepare(
          'UPDATE leads SET brand_id=? WHERE id=? AND project_id=? AND brand_id IS NULL',
        ).run(mailboxBrandId, options.leadId, options.projectId);
      }
      advanceStage(db, { projectId: options.projectId, leadId: options.leadId, to: 'CONTACTED' });
      if (mailKind === 'reply') {
        const handledAt = new Date(sendNowMs).toISOString();
        db.prepare(`UPDATE incoming_messages SET handled_at=COALESCE(handled_at,?)
          WHERE project_id=? AND lead_id=? AND id<=? AND lower(trim(from_email))=?`)
          .run(handledAt, options.projectId, options.leadId, options.replyId, recipient);
      }
      audit(
        db,
        options.projectId,
        options.actor,
        'lead.email_sent',
        'Message accepted by the mailbox for lead #' + options.leadId + '.',
      );
      return id;
    })();
  }
  function verifyFiles(
    options: { projectId: number; leadId: number; files?: OutgoingFile[] },
    mailboxId: number | null,
    recipient: string,
  ) {
    for (const file of options.files || []) {
      const stored = db
        .prepare('SELECT generated FROM email_files WHERE project_id=? AND id=?')
        .get(options.projectId, file.fileId) as { generated: number } | undefined;
      if (!stored) throw new HttpError(409, 'File unavailable for this project.');
      if (!stored.generated) continue;
      const snapshot = db
        .prepare(
          `SELECT i.facts_json FROM company_images i JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
          WHERE i.project_id=? AND i.lead_id=? AND i.file_id=? AND i.superseded_at IS NULL
            AND (l.brand_id IS NULL OR i.brand_id=l.brand_id) AND i.lead_revision=l.revision
            AND i.brand_id=(SELECT brand_id FROM mailboxes WHERE project_id=i.project_id AND id=?)`,
        )
        .pluck()
        .get(options.projectId, options.leadId, file.fileId, mailboxId);
      if (!snapshot || snapshot !== imageSnapshot?.(options.projectId, options.leadId))
        throw new HttpError(409, 'That image is outdated or was made for another company.');
      if (
        !db
          .prepare(
            "SELECT 1 FROM email_messages WHERE lower(trim(to_email))=? AND status='SENT' LIMIT 1",
          )
          .get(recipient)
      )
        throw new HttpError(
          409,
          'The company image goes in the second email. Send the first email first.',
        );
    }
  }
  return { send, recover, verifyFiles };
}

/** Recipient-owned preference endpoint. The unguessable token is its authority, not a workspace session. */
export function installUnsubscribe(app: Express, db: DB) {
  const page = (message: string, form = '') =>
    '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Email preferences</title></head><body><main><h1>Email preferences</h1><p>' +
    message +
    '</p>' +
    form +
    '</main></body></html>';
  app.get('/unsubscribe/:token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const token = String(req.params.token);
    if (
      !/^[a-f0-9]{64}$/.test(token) ||
      !db.prepare('SELECT 1 FROM unsubscribe_tokens WHERE token_hash=?').get(hash(token))
    )
      return void res.status(404).send(page('This link is not valid.'));
    res
      .type('html')
      .send(
        page(
          'Stop further emails from this workspace.',
          '<form method="post"><button type="submit">Unsubscribe</button></form>',
        ),
      );
  });
  app.post('/unsubscribe/:token', (req, res) => {
    const token = String(req.params.token);
    const row = /^[a-f0-9]{64}$/.test(token)
      ? (db
          .prepare('SELECT recipient FROM unsubscribe_tokens WHERE token_hash=?')
          .get(hash(token)) as { recipient: string } | undefined)
      : undefined;
    if (!row) return void res.status(404).send(page('This link is not valid.'));
    applyUnsubscribe(db, {
      recipient: row.recipient,
      reason: 'Recipient requested unsubscribe.',
      source: 'link',
    });
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(page('You have been unsubscribed. No further emails will be sent.'));
  });
}
