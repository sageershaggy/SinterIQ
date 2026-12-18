import { workspaceFooter } from './workspace-profile-schema';
import { firstEmailProblems, isFirstEmail, placeholderProblems } from './first-email-guards';
import crypto from 'node:crypto';
import type { Express } from 'express';
import { audit, hash, now, type DB } from './database';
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
import { HttpError } from './validation';
import { notifyLead } from './workspace';
import { primaryMailTo, recordBounce } from './bounces';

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

export function remainingSends(db: DB, recipient: string) {
  // Old messages predate the ledger. Exclude those already linked to a delivery.
  const { count } = db
    .prepare(
      `SELECT
    (SELECT COUNT(*) FROM email_deliveries WHERE recipient=? AND status IN ('SENDING','SENT','UNKNOWN')) +
    (SELECT COUNT(*) FROM email_messages m WHERE lower(trim(m.to_email))=? AND m.status='SENT'
      AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.message_id=m.id)) AS count`,
    )
    .get(recipient, recipient) as { count: number };
  return Math.max(0, 3 - count);
}

export function suppressRecipient(db: DB, recipient: string, reason: string) {
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO email_suppressions VALUES (?,?,?)').run(
      recipient,
      reason,
      now(),
    );
    // Stop enrollments keyed to this address, and any still-running sequence that already
    // delivered (or attempted delivery) to it — a step's custom To can differ from the
    // enrollment's stored contact_email.
    db.prepare(
      `UPDATE funnel_enrollments SET status='UNSUBSCRIBED',reason=?,updated_at=?
      WHERE status IN ('QUEUED','SENDING','BLOCKED') AND (
        recipient=?
        OR (contact_id IS NULL AND lead_id IN (${primaryMailTo("'SENDING','SENT','UNKNOWN'")}))
      )`,
    ).run(reason, now(), recipient, recipient);
    // An opt-out is an answer from the company: the sequences to the other people there stop
    // too. They did not opt out themselves, so their own addresses stay unsuppressed.
    db.prepare(
      `UPDATE funnel_enrollments SET status='STOPPED',stop_cause='OPTED_OUT',
        reason='Someone at this company opted out, so the follow-ups stopped.',updated_at=?
      WHERE status IN ('QUEUED','SENDING','BLOCKED') AND lead_id IN (
        SELECT lead_id FROM email_deliveries
        WHERE recipient=? AND status IN ('SENDING','SENT','UNKNOWN')
      )`,
    ).run(now(), recipient);
    db.prepare(
      "UPDATE leads SET outreach_status='UNSUBSCRIBED' WHERE lower(trim(contact_email))=?",
    ).run(recipient);
  })();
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
 * Returns true when an incoming unsubscribe reply predates a newer action (removing a block,
 * recording a newer outreach outcome, handling a newer reply, or sending a newer email).
 */
export function isHistoricalUnsubscribe(
  db: DB,
  options: { projectId: number; leadId: number; fromEmail: string; receivedAt: string },
): boolean {
  const receivedAt = options.receivedAt;
  const receivedMs = Date.parse(receivedAt);
  let normalized = '';
  try {
    normalized = recipientKey(options.fromEmail);
  } catch {
    normalized = options.fromEmail.trim().toLowerCase();
  }
  if (normalized) {
    const removed = db
      .prepare('SELECT value FROM meta WHERE key=?')
      .get('unsuppressed_at:' + hash(normalized)) as { value: string } | undefined;
    if (removed && removed.value > receivedAt) return true;
    if (
      db
        .prepare(
          "SELECT 1 FROM email_messages WHERE lower(trim(to_email))=? AND status='SENT' AND created_at>? LIMIT 1",
        )
        .get(normalized, receivedAt)
    )
      return true;
    if (
      Number.isFinite(receivedMs) &&
      db
        .prepare(
          "SELECT 1 FROM email_deliveries WHERE recipient=? AND status IN ('SENDING','SENT','UNKNOWN') AND started_at>? LIMIT 1",
        )
        .get(normalized, receivedMs)
    )
      return true;
  }
  if (
    db
      .prepare(
        'SELECT 1 FROM outreach_events WHERE project_id=? AND lead_id=? AND created_at>? LIMIT 1',
      )
      .get(options.projectId, options.leadId, receivedAt)
  )
    return true;
  if (
    db
      .prepare(
        'SELECT 1 FROM incoming_messages WHERE project_id=? AND lead_id=? AND handled_at IS NOT NULL AND handled_at>? LIMIT 1',
      )
      .get(options.projectId, options.leadId, receivedAt)
  )
    return true;
  return false;
}

/**
 * Shared unsubscribe suppression path used both when a person marks a reply UNSUBSCRIBE in Inbox
 * and when an incoming reply matches the unsubscribe heuristic on sync.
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
    notifyTitle?: string;
    notifyKind?: string;
    notifyAccountId?: number;
  },
) {
  const lead = db
    .prepare('SELECT id, name, contact_email, assigned_to FROM leads WHERE id=? AND project_id=?')
    .get(options.leadId, options.projectId) as
    | { id: number; name: string; contact_email: string; assigned_to: number | null }
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');

  db.transaction(() => {
    const stamp = now();
    db.prepare(
      "INSERT INTO outreach_events (project_id,lead_id,outcome,notes,created_by,created_at) VALUES (?,?,'UNSUBSCRIBED',?,?,?)",
    ).run(options.projectId, options.leadId, options.notes, options.actor, stamp);
    db.prepare("UPDATE leads SET outreach_status='UNSUBSCRIBED' WHERE id=? AND project_id=?").run(
      options.leadId,
      options.projectId,
    );
    db.prepare(
      `UPDATE funnel_enrollments SET status='UNSUBSCRIBED',stop_cause='OPTED_OUT',reason=?,updated_at=?
       WHERE project_id=? AND lead_id=? AND status!='UNSUBSCRIBED'`,
    ).run(options.notes, stamp, options.projectId, options.leadId);

    const targets = new Set<string>();
    for (const raw of [lead.contact_email, options.fromEmail]) {
      if (!raw || !raw.trim()) continue;
      try {
        targets.add(recipientKey(raw));
      } catch {
        // Ignore malformed inbound sender or blank contact email.
      }
    }
    for (const recipient of targets) {
      suppressRecipient(db, recipient, options.reason);
    }

    audit(
      db,
      options.projectId,
      options.actor,
      'lead.outreach_unsubscribed',
      'Lead #' + options.leadId + ': ' + options.notes,
    );
    if (options.notifyTitle) {
      notifyLead(
        db,
        options.projectId,
        options.leadId,
        options.notifyKind ?? 'email',
        options.notifyTitle,
        options.notifyAccountId,
      );
    }
  })();
}

export function assertCanContact(db: DB, recipient: string) {
  const suppressed = db
    .prepare('SELECT reason FROM email_suppressions WHERE recipient=?')
    .get(recipient) as { reason: string } | undefined;
  if (suppressed)
    throw new HttpError(
      409,
      /^Email bounced/.test(suppressed.reason)
        ? 'Email to this address bounced. No further email can be sent to it.'
        : 'This recipient has opted out. No further email can be sent.',
    );
  if (!remainingSends(db, recipient))
    throw new HttpError(409, 'The three-email limit for this recipient has been reached.');
}

export function createOutreach(
  db: DB,
  deliver: Send,
  publicOrigin: string,
  clock: () => number = Date.now,
  imageSnapshot?: (projectId:number,leadId:number)=>string,
) {
  function recover() {
    // SMTP acceptance may have preceded a crash. Never automatically resend that attempt.
    db.prepare(
      `UPDATE email_messages SET error='Delivery interrupted; check the mailbox before contacting again.'
      WHERE EXISTS (SELECT 1 FROM email_deliveries d WHERE d.message_id=email_messages.id
        AND d.project_id=email_messages.project_id AND d.lead_id=email_messages.lead_id
        AND d.status='SENDING' AND d.started_at<?)`,
    ).run(clock() - 10 * 60_000);
    db.prepare(
      `UPDATE email_deliveries SET status='UNKNOWN',error='Delivery interrupted; check the mailbox before contacting again.'
      WHERE status='SENDING' AND started_at<?`,
    ).run(clock() - 10 * 60_000);
  }

  async function send(options: {
    projectId: number;
    leadId: number;
    actor: string;
    sentByAccountId?: number | null;
    kind?: 'outreach' | 'reply';
    actorId?: number | null;
    config: SmtpConfig;
    to: string;
    subject: string;
    text: string;
    html: string;
    deliveryKey?: string;
    beforeSend?: () => void;
    inReplyTo?: string;
    files?: OutgoingFile[];
    nowMs?: number;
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
      (project_id,lead_id,to_email,subject,body,status,error,created_by_id,created_by,created_at,from_email,mailbox_id,sent_by_account_id,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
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
        ).lastInsertRowid,
      );
    };
    let plainTextOnly = false;
    let workspaceLines: string[] = [];
    let deliveryId: number;
    let mailboxBrandId: number | undefined;
    try {
      const reservation = db.transaction(() => {
        if (db.prepare('SELECT 1 FROM email_deliveries WHERE delivery_key=?').get(key))
          throw new HttpError(
            409,
            'This message already has a delivery attempt. Check its history.',
          );
        assertCanContact(db, recipient);
        // Determine the format before this reservation counts as a delivery.
        plainTextOnly = mailKind === 'outreach' && isFirstEmail(db, options.projectId, options.leadId);
        assertStageOpen(db, options.projectId, options.leadId);
        workspaceLines = workspaceFooter(db, options.config.signature || '');
        if (workspaceLines.length) {
          const text = workspaceLines.join('\n');
          const problems = plainTextOnly
            ? firstEmailProblems({ subject: '', text: options.text + '\n' + text, html: null,
                attachments: 0, inline_images: 0, designed: false })
            : placeholderProblems({ subject: '', text, html: null });
          const problem = problems.find((item) => item.severity === 'error');
          if (problem) throw new HttpError(409, problem.message);
        }
        for (const file of options.files || []) {
          const stored=db.prepare('SELECT generated FROM email_files WHERE project_id=? AND id=?').get(options.projectId,file.fileId) as {generated:number}|undefined;
          if (!stored) throw new HttpError(409,'File unavailable for this project.');
          if (!stored.generated) continue;
          const snapshot=db.prepare(`SELECT i.facts_json FROM company_images i JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
            WHERE i.project_id=? AND i.lead_id=? AND i.file_id=? AND i.superseded_at IS NULL
              AND (l.brand_id IS NULL OR i.brand_id=l.brand_id) AND i.lead_revision=l.revision
              AND i.brand_id=(SELECT brand_id FROM mailboxes WHERE project_id=i.project_id AND id=?)`).pluck().get(options.projectId,options.leadId,file.fileId,mailboxId);
          if (!snapshot || snapshot!==imageSnapshot?.(options.projectId,options.leadId))
            throw new HttpError(409,'That image is outdated or was made for another company.');
          if (!db.prepare("SELECT 1 FROM email_messages WHERE lower(trim(to_email))=? AND status='SENT' LIMIT 1").get(recipient))
            throw new HttpError(409,'The company image goes in the second email. Send the first email first.');
        }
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
        const mailboxRow =
          mailboxId !== null
            ? (db
                .prepare(
                  'SELECT id, brand_id, active, daily_cap, warmup_started_on, paused_at, spf_status, dkim_status, dmarc_status FROM mailboxes WHERE id=? AND project_id=?',
                )
                .get(mailboxId, options.projectId) as
                | {
                    id: number;
                    brand_id: number;
                    active: number;
                    daily_cap: number;
                    warmup_started_on: string;
                    paused_at: string | null;
                    spf_status: string;
                    dkim_status: string;
                    dmarc_status: string;
                  }
                | undefined)
            : undefined;
        if (!mailboxRow || !mailboxRow.active)
          throw new HttpError(500, 'The mailbox does not belong to this project.');
        if (
          mailboxRow.paused_at !== null ||
          mailboxRow.spf_status === 'fail' ||
          mailboxRow.dkim_status === 'fail' ||
          mailboxRow.dmarc_status === 'fail'
        )
          throw new HttpError(
            409,
            'This mailbox is paused or failing DNS checks and cannot send right now.',
          );
        // Re-check the mailbox's daily cap inside the reservation transaction so interleaved
        // composer and worker sends can never exceed it. Replies are never refused by the cap.
        if (mailKind === 'outreach') {
          const policy = readSendingPolicy(db);
          const cap = effectiveCap(mailboxRow, policy, sendNowMs);
          if (sentToday(db, mailboxRow.id, sendNowMs, policy.timezone) >= cap) {
            throw new DailyCapReachedError(mailboxDailyLimitMessage(cap));
          }
        }
        assertAddress(options.config.from_email, 'Sender');
        assertAddress(options.config.reply_to || options.config.from_email, 'Reply-to');
        if (options.config.copy_to) assertAddress(options.config.copy_to, 'Copy address');
        if (
          db
            .prepare("SELECT 1 FROM email_deliveries WHERE recipient=? AND status='SENDING'")
            .get(recipient)
        )
          throw new HttpError(409, 'A message is already being sent to this recipient.');
        options.beforeSend?.();
        assertStageOpen(db, options.projectId, options.leadId);
        assertBrandMailboxAndFix(
          db,
          options.projectId,
          options.leadId,
          mailboxRow.brand_id,
          mailKind,
        );
        const id = Number(
          db
            .prepare(
              `INSERT INTO email_deliveries
          (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id) VALUES (?,?,?,?,'SENDING',?,?)`,
            )
            .run(key, options.projectId, options.leadId, recipient, sendNowMs, mailboxRow.id)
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
        return { id, messageId, brandId: mailboxRow.brand_id };
      })();
      deliveryId = reservation.id;
      pendingMessageId = reservation.messageId;
      mailboxBrandId = reservation.brandId;
      db.prepare(
        'UPDATE email_messages SET internet_message_id=? WHERE project_id=? AND lead_id=? AND id=?',
      ).run(internetMessageId, options.projectId, options.leadId, pendingMessageId);
    } catch (error) {
      // Idempotency conflicts should not duplicate history.
      if (!db.prepare('SELECT 1 FROM email_deliveries WHERE delivery_key=?').get(key))
        log('FAILED', error instanceof HttpError ? error.message : 'Delivery blocked.');
      throw error;
    }
    const token = crypto.randomBytes(32).toString('hex');
    const unsubscribeUrl = publicOrigin ? publicOrigin + '/unsubscribe/' + token : '';
    if (unsubscribeUrl)
      db.prepare('INSERT INTO unsubscribe_tokens VALUES (?,?)').run(hash(token), recipient);
    const sender = assertAddress(options.config.from_email, 'Sender');
    const replyTo = assertAddress(options.config.reply_to || sender, 'Reply-to');
    const footer =
      '\n\n' +
      (options.config.signature ? options.config.signature + '\n' : '') +
      workspaceLines.map((line) => line + '\n').join('') +
      options.config.from_name +
      ' <' +
      sender +
      '>\n' +
      (unsubscribeUrl
        ? 'Unsubscribe: ' + unsubscribeUrl
        : 'Reply with "unsubscribe" to stop further emails.');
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
    const html = options.html.includes('<!--outreach-footer-->')
      ? options.html.replace('<!--outreach-footer-->', footerHtml)
      : options.html.includes('</body>')
        ? options.html.replace('</body>', footerHtml + '</body>')
        : options.html + footerHtml;
    try {
      await deliver(options.config, {
        to: recipient,
        subject,
        text: options.text + footer,
        messageId: internetMessageId,
        inReplyTo: options.inReplyTo,
        html,
        plainTextOnly,
        replyTo,
        bcc: options.config.copy_to
          ? assertAddress(options.config.copy_to, 'Copy address')
          : undefined,
        unsubscribeUrl: unsubscribeUrl || undefined,
        attachments: options.files?.map((file) => ({
          filename: file.filename,
          content: file.content,
          contentType: file.contentType,
          cid: file.cid,
        })),
        beforeSend: () => {
          if (db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(recipient))
            throw new HttpError(409, 'The recipient opted out before delivery.');
          options.beforeSend?.();
          assertStageOpen(db, options.projectId, options.leadId);
        },
      });
    } catch (error) {
      if (error instanceof HttpError && error.status < 500) {
        const messageId = log('FAILED', error.message);
        db.prepare(
          "UPDATE email_deliveries SET status='BLOCKED',message_id=?,error=? WHERE id=?",
        ).run(messageId, error.message, deliveryId);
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
      notifyLead(db, options.projectId, options.leadId, 'email', 'Email sent: ' + options.subject);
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
        let maxIncomingId: number | null = null;
        if (options.inReplyTo) {
          const matched = db
            .prepare(
              `SELECT id FROM incoming_messages
               WHERE project_id=? AND lead_id=? AND lower(trim(from_email))=?
                 AND (internet_message_id=? OR instr(internet_message_id, ?)>0)
               ORDER BY id DESC LIMIT 1`,
            )
            .get(
              options.projectId,
              options.leadId,
              recipient,
              options.inReplyTo,
              options.inReplyTo,
            ) as { id: number } | undefined;
          if (matched) maxIncomingId = matched.id;
        }
        if (maxIncomingId !== null) {
          db.prepare(
            `UPDATE incoming_messages SET handled_at=COALESCE(handled_at,?)
             WHERE project_id=? AND lead_id=? AND lower(trim(from_email))=? AND id<=?`,
          ).run(handledAt, options.projectId, options.leadId, recipient, maxIncomingId);
        } else {
          db.prepare(
            `UPDATE incoming_messages SET handled_at=COALESCE(handled_at,?)
             WHERE project_id=? AND lead_id=? AND lower(trim(from_email))=?`,
          ).run(handledAt, options.projectId, options.leadId, recipient);
        }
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
  return { send, recover };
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
    suppressRecipient(db, row.recipient, 'Recipient requested unsubscribe.');
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(page('You have been unsubscribed. No further emails will be sent.'));
  });
}
