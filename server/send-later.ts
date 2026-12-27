import { deliveryApproval, isCopiedSubject, requireSendGate, approvalReason } from './send-gate';
import { projectForWork } from './lead-query';
import { messageSignature } from './signature';
import { contactDeliverySlot, recipients, messageRecipients } from './contact-mail';
import { endGeneration, needsPreview, checkApproval, generatedFlags, recipientDetails, snapshot } from './draft-review';
import { approvedTemplate } from './template-access';
import { submission } from './submissions';
import type { Express } from 'express';
import { z } from 'zod';
import { workspaceFooter } from './workspace-profile-schema';
import { hash, audit, type DB, type Secrets } from './database';
import { currentStage } from './stages';
import { assertStageOpen, stageOpen } from './gate';
import { assertAddress, renderEmail } from './email';
import { leadEffectiveBrandId, readBrandName } from './brands';
import { pickMailbox } from './mailbox-pick';
import { applyMerge, mergeContext, unfilledPlaceholders } from './email-blocks';
import { emailRecipient, scheduledRecipient } from './email-recipient';
import { withMessageFields } from './dna-fields';
import { renderHtmlEmail, unfilledPlaceholdersInNodes } from './email-html';
import { countImagesInNodes, findPlaceholders, firstEmailProblems, isFirstEmail } from './first-email-guards';
import { imageLoader, loadFiles } from './email-files';
import { messageIds } from './imap';
import { outreachAddresses, targetContactId } from './outreach-address';
import { assertOutreachAllowed, DeliveryHold, inboxHealthySql, recipientKey, type createOutreach, type OutgoingFile } from './outreach';
import type { createFunnels } from './funnels';
import { notifyLead, savedDraft } from './workspace';
import { calendarDay, HttpError, positiveId, requiredText, text } from './validation';
import {
  textToHtml,
  emailText,
  fileIds,
  hasContent,
  maxEmailHtml,
  parseEmailHtml,
  sanitizeEmailHtml,
  serializeEmailHtml,
} from '../shared/email-html';
import {
  nextContactSlot,
  nextWorkingSlot,
  recipientZone,
  scheduledEmailStatuses,
  validateSendLaterTime,
  type ScheduledEmailItem,
  type ScheduledEmailStatus,
} from '../shared/send-later';
import type { EmailDraftDocument } from '../shared/email';
import type { Lead, Project, User } from '../shared/types';

const scheduledTimeSchema = z.union([z.string().trim().min(1).max(60), z.number().finite()]);

const scheduleSchema = z
  .object({
    to: requiredText(200),
    contacts: recipients.optional(),
    reviewed: z.array(z.string().length(64)).max(3).optional(),
    contact_id: z.number().int().positive().optional(),
    subject: requiredText(200).min(3),
    preview_text: text(200).default(''),
    html: z.string().max(maxEmailHtml).optional(),
    body: text(20000).default(''),
    attachment_ids: z.array(z.number().int().positive()).max(10).default([]),
    funnel_id: z.number().int().positive().nullable().optional(),
    followups: z.array(z.string().max(40)).max(3).optional(),
    template_id: z.number().int().positive().nullable().optional(),
    template_revision: z.number().int().positive().nullable().optional(),
    reply_to_message_id: z.number().int().positive().optional(),
    scheduled_for: scheduledTimeSchema,
    request_id: z.uuid().optional(),
    draft_revision: z.number().int().positive().optional(),
    // Accepted for older clients. Only saved server provenance and approval are authoritative.
    ai_origin: z.unknown().optional(),
    ai_approved: z.unknown().optional(),
    clear_draft: z.boolean().default(false),
  })
  .strict();

const editScheduledSchema = z
  .object({
    reviewed: z.string().length(64).optional(),
    preview_only: z.boolean().optional(),
    revision: z.number().int().positive().optional(),
    to: requiredText(200).optional(),
    contact_id: z.number().int().positive().optional(),
    subject: requiredText(200).min(3).optional(),
    preview_text: text(200).optional(),
    html: z.string().max(maxEmailHtml).optional(),
    body: text(20000).optional(),
    attachment_ids: z.array(z.number().int().positive()).max(10).optional(),
    funnel_id: z.number().int().positive().nullable().optional(),
    followups: z.array(z.string().max(40)).max(3).optional(),
    scheduled_for: scheduledTimeSchema.optional(),
  })
  .strict();

const cancelSchema = z
  .object({
    revision: z.number().int().positive().optional(),
    restore_draft: z.boolean().default(false),
  })
  .strict();

interface ScheduledRow {
  assistant_sender_hash: string | null;
  revision: number;
  recipient_zone: string;
  id: number;
  project_id: number;
  lead_id: number;
  lead_name?: string;
  lead_country?: string;
  account_id: number;
  created_by: string;
  to_email: string;
  contact_id: number | null;
  subject: string;
  preview_text: string;
  html: string;
  body: string;
  attachment_ids_json: string;
  funnel_id: number | null;
  followups_json: string;
  template_id: number | null;
  template_revision: number | null;
  reply_to_message_id: number | null;
  lead_revision: number;
  brand_id: number | null;
  original_scheduled_for: number | null;
  scheduled_for: number;
  recipient_tz_label: string;
  status: ScheduledEmailStatus;
  blocked_reason: string;
  sent_message_id: number | null;
  approval_hash: string | null;
  delivery_approval: string | null;
  short_signature: number | null;
  ai_origin: number;
  ai_approved_at: string | null;
  ai_approved_by_id: number | null;
  created_at: string;
  updated_at: string;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function parseScheduledForMs(value: string | number): number {
  if (typeof value === 'number') return Math.round(value);
  calendarDay.parse(value.slice(0, 10));
  return Date.parse(value);
}

function scheduledDocument(row: ScheduledRow) {
  return {
    to: row.to_email,
    contact_id: row.contact_id,
    subject: row.subject,
    preview_text: row.preview_text,
    html: row.html,
    body: row.body,
    attachment_ids: parseJsonArray<number>(row.attachment_ids_json),
    funnel_id: row.funnel_id,
    followups: parseJsonArray<string>(row.followups_json),
    template_id: row.template_id,
    template_revision: row.template_revision,
    reply_to_message_id: row.reply_to_message_id,
  };
}

function requireSavedRecipient(recipient: ReturnType<typeof emailRecipient>) {
  if (!recipient.saved)
    throw new HttpError(400, 'Choose an email address saved on this company or add the contact first.');
}

function serializeScheduled(db: DB, row: ScheduledRow): ScheduledEmailItem {
  const lead =
    row.lead_name !== undefined
      ? { name: row.lead_name, country: row.lead_country || '' }
      : ((db
          .prepare('SELECT name, country FROM leads WHERE id=? AND project_id=?')
          .get(row.lead_id, row.project_id) as { name: string; country: string } | undefined) ?? {
          name: `Company #${row.lead_id}`,
          country: '',
        });
  const locked = !stageOpen(currentStage(db, row.project_id, row.lead_id));
  return {
    revision: row.revision,
    recipient_zone: row.recipient_zone,
    contact_locked: locked,
    id: row.id,
    project_id: row.project_id,
    lead_id: row.lead_id,
    lead_name: lead.name,
    lead_country: lead.country,
    account_id: row.account_id,
    created_by: row.created_by,
    to_email: locked ? '' : row.to_email,
    subject: locked ? '' : row.subject,
    preview_text: locked ? '' : row.preview_text,
    html: locked ? '' : row.html || textToHtml(row.body),
    attachment_ids: locked ? [] : parseJsonArray<number>(row.attachment_ids_json),
    funnel_id: row.funnel_id,
    followups: locked ? [] : parseJsonArray<string>(row.followups_json),
    template_id: row.template_id,
    template_revision: row.template_revision,
    brand_id: row.brand_id,
    brand_name: row.brand_id !== null ? readBrandName(db, row.brand_id) : '',
    original_scheduled_for: row.original_scheduled_for,
    scheduled_for: row.scheduled_for,
    scheduled_iso: new Date(row.scheduled_for).toISOString(),
    recipient_tz_label: row.recipient_tz_label,
    status: row.status,
    blocked_reason: locked ? '' : row.blocked_reason,
    sent_message_id: row.sent_message_id,
    ai_origin: Boolean(row.ai_origin),
    ai_approved_at: row.ai_approved_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function writeDraftForBlocked(
  db: DB,
  row: ScheduledRow,
  reason: string,
  stamp: string,
  previousRevision = 0,
) {
  const existing = savedDraft(db, row.project_id, row.lead_id, row.account_id);
  if (existing.document || !row.to_email) return false;
  const nextDoc: EmailDraftDocument = {
    reply_to_message_id: row.reply_to_message_id ?? undefined,
    contact_id: row.contact_id ?? undefined,
    to: row.to_email,
    subject: row.subject,
    preview_text: row.preview_text,
    html: row.html || textToHtml(row.body),
    attachment_ids: parseJsonArray<number>(row.attachment_ids_json),
    funnel_id: row.funnel_id,
    followups: parseJsonArray<string>(row.followups_json),
    template_id: row.template_id,
    template_revision: row.template_revision,
    blocked_reason: reason,
  };
  return (
    db
      .prepare(
        `INSERT INTO email_drafts
      (project_id,lead_id,account_id,revision,document_json,updated_at,ai_unapproved,ai_approved_at,voice_flags_json,machine_written)
     VALUES (?,?,?,?,?,?,?,NULL,?,0)
     ON CONFLICT(project_id,lead_id,account_id) DO NOTHING`,
      )
      .run(
        row.project_id,
        row.lead_id,
        row.account_id,
        previousRevision + 1,
        JSON.stringify(nextDoc),
        stamp,
        row.ai_origin,
        JSON.stringify(
          generatedFlags(db, row.project_id, row.lead_id, row.account_id, nextDoc) ?? {},
        ),
      ).changes === 1
  );
}

/**
 * Send later & Outbox: schedule individual outreach emails inside recipient working hours,
 * enforce AI draft approval before scheduling, let senders edit/reschedule/cancel in the Outbox,
 * and re-verify every sending gate at send time (converting blocked sends back into drafts with
 * a bell notice to the sender).
 */
export function createSendLater(options: {
  db: DB;
  secrets: Secrets;
  getProject: (db: DB, id: number, user?: User) => Project;
  getLead: (db: DB, project: Project, id: number) => Lead;
  outreach: ReturnType<typeof createOutreach>;
  funnels: ReturnType<typeof createFunnels>;
  clock?: () => number;
}) {
  const { db, secrets, getProject, getLead, outreach, funnels } = options;
  const clock = options.clock ?? Date.now;
  let running = false;

  /**
   * Renders & validates message content against merge fields, placeholders, first-email guards,
   * and project files. Used both at schedule/edit time and again at actual send time.
   */
  function buildAndValidateMessage(params: {
    project: Project;
    lead: Lead;
    actor: User;
    to: string;
    recipient: ReturnType<typeof emailRecipient>;
    context?: ReturnType<typeof mergeContext>;
    subject: string;
    previewText: string;
    html: string;
    body: string;
    attachmentIds: number[];
    replyToMessageId?: number | null;
    funnelId?: number | null;
    followups?: string[];
    nowMs: number;
    metadataOnly?: boolean;
    shortSignature?: number | null;
    firstSendMs?: number;
    scheduledId?: number;
  }) {
    const to = assertAddress(params.to, 'The recipient address');
    let inReplyTo: string | undefined;
    let pinnedMailboxId: number | undefined;
    let mailKind: 'outreach' | 'reply' = 'outreach';

    if (params.replyToMessageId) {
      const incoming = db
        .prepare(
          'SELECT internet_message_id,from_email,mailbox_id FROM incoming_messages WHERE project_id=? AND lead_id=? AND id=?',
        )
        .get(params.project.id, params.lead.id, params.replyToMessageId) as
        { internet_message_id: string; from_email: string; mailbox_id: number | null } | undefined;
      if (!incoming) throw new HttpError(404, 'Reply message not found for this lead.');
      if (incoming.from_email.toLowerCase() !== to.toLowerCase()) {
        throw new HttpError(400, 'Send this reply to the original sender.');
      }
      inReplyTo = messageIds(incoming.internet_message_id)[0];
      mailKind = 'reply';
      if (incoming.mailbox_id !== null) pinnedMailboxId = incoming.mailbox_id;
    }

    const brandId = leadEffectiveBrandId(db, params.lead);
    const picked = pickMailbox(db, secrets, {
      projectId: params.project.id,
      brandId,
      accountId: params.actor.id,
      accountRole: params.actor.role,
      kind: mailKind,
      pinnedMailboxId,
      nowMs: params.nowMs,
    });
    const config = picked.config;
    // A sibling can send first. Keep the approved format, but render the live signature.
    const first = isFirstEmail(db, params.project.id, params.lead.id);
    const shortSignature = first || params.shortSignature === 1;
    const signature = messageSignature(db, params.project.id, params.lead.id, config, shortSignature);
    const sender = config.from_name || params.actor.name;
    const context = params.context
      ? { ...params.context, sender_name: sender }
      : mergeContext(db, params.lead, sender, params.recipient);

    const mergedSubject = applyMerge(params.subject.replace(/[\r\n]+/g, ' ').trim(), context);
    if (mergedSubject.missing.length) {
      throw new HttpError(400, 'Fill missing subject fields: ' + mergedSubject.missing.join(', '));
    }
    const subject = mergedSubject.merged;
    const mergedPreview = params.previewText
      ? applyMerge(params.previewText, context)
      : { merged: '', missing: [] as string[] };
    if (mergedPreview.missing.length) {
      throw new HttpError(
        400,
        'Fill missing preview text fields: ' + mergedPreview.missing.join(', '),
      );
    }
    const copied = isCopiedSubject(db, params.project.id, params.lead.id, params.replyToMessageId, subject);
    const subjectPlaceholders = copied ? [] : findPlaceholders(subject);
    const previewPlaceholders = mergedPreview.merged ? findPlaceholders(mergedPreview.merged) : [];

    const plan = params.funnelId
      ? funnels.planCampaign(
          params.project,
          params.lead.id,
          params.funnelId,
          to,
          params.followups,
          config,
          sender,
          params.recipient.contact_id,
          params.firstSendMs,
          params.scheduledId,
        )
      : null;

    let inline: OutgoingFile[] = [];
    const built = params.html
      ? (() => {
          if (!hasContent(params.html)) {
            throw new HttpError(400, 'Write the message before scheduling.');
          }
          const rendered = renderHtmlEmail(params.html, {
            projectId: params.project.id,
            context,
            fromName: config.from_name,
            fromEmail: config.from_email,
            ...signature,
            previewText: params.previewText,
            includeFooter: false,
            images: 'cid',
            loadImages: imageLoader(db, params.project.id, params.metadataOnly),
          });
          if (rendered.missingMergeFields.length) {
            throw new HttpError(
              400,
              'Fill missing message fields: ' + rendered.missingMergeFields.join(', '),
            );
          }
          const placeholders = [
            ...new Set([
              ...subjectPlaceholders,
              ...previewPlaceholders,
              ...unfilledPlaceholdersInNodes(rendered.nodes, { allowMergeTags: false }),
            ]),
          ];
          if (placeholders.length) {
            throw new HttpError(
              400,
              'Replace the placeholder before sending: ' + placeholders.join(', '),
            );
          }
          const shown = fileIds(
            parseEmailHtml(params.html, { projectId: params.project.id }),
            params.project.id,
          );
          if (rendered.inline.length !== shown.length) {
            throw new HttpError(
              400,
              'An image in this email is no longer available. Add it again.',
            );
          }
          inline = rendered.inline;
          return {
            html: rendered.html,
            text: rendered.text,
            bodyText: emailText(rendered.nodes),
            bodyHtml: serializeEmailHtml(rendered.nodes),
            inlineImages: countImagesInNodes(rendered.nodes),
          };
        })()
      : (() => {
          if (params.body.trim().length < 20) {
            throw new HttpError(400, 'Write a message of at least 20 characters.');
          }
          const body = applyMerge(params.body, context);
          if (body.missing.length) {
            throw new HttpError(400, 'Fill missing message fields: ' + body.missing.join(', '));
          }
          const placeholders = [
            ...new Set([
              ...subjectPlaceholders,
              ...previewPlaceholders,
              ...findPlaceholders(body.merged),
            ]),
          ];
          if (placeholders.length) {
            throw new HttpError(
              400,
              'Replace the placeholder before sending: ' + placeholders.join(', '),
            );
          }
          return {
            html: renderEmail({
              body: body.merged,
              previewText: mergedPreview.merged,
              fromName: config.from_name,
              fromEmail: config.from_email,
              ...signature,
              leadName: params.lead.name,
              includeFooter: false,
            }),
            text: body.merged,
            bodyText: body.merged,
            bodyHtml: null as string | null,
            inlineImages: 0,
          };
        })();

    if (first) {
      const guardError = firstEmailProblems(
        {
          subject: copied ? '' : subject,
          previewText: mergedPreview.merged,
          text: built.bodyText,
          html: built.bodyHtml,
          attachments: params.attachmentIds.length,
          inline_images: Math.max(inline.length, built.inlineImages),
          designed: false,
        },
        { rules: params.project },
      ).find((problem) => problem.severity === 'error');
      if (guardError) throw new HttpError(400, guardError.message);
    }

    const loaded = loadFiles(
      db,
      params.project.id,
      params.attachmentIds,
      inline.map((file) => file.fileId),
      params.metadataOnly,
    );
    const files: OutgoingFile[] = [
      ...inline,
      ...loaded.attachments.map((file) => ({
        fileId: file.id,
        filename: file.filename,
        content: file.data,
        contentType: file.content_type,
      })),
    ];

    const finalMessage = {
      to,
      subject,
      text: built.text,
      html: built.html,
      replyId: params.replyToMessageId,
    };
    requireSendGate(db, {
      ...finalMessage,
      projectId: params.project.id,
      leadId: params.lead.id,
      config,
      first: shortSignature,
    });
    return {
      approval: deliveryApproval(db, finalMessage, config),
      shortSignature,
      signature: signature.signature,
      previewText: mergedPreview.merged,
      to,
      subject,
      inReplyTo,
      mailKind,
      brandId,
      picked,
      plan,
      built,
      files,
    };
  }

  function blockScheduled(row: ScheduledRow, reason: string, timeMs: number) {
    const stamp = new Date(timeMs).toISOString();
    const cleanReason = reason.trim().slice(0, 500) || 'Blocked by a sending rule at send time.';
    const leadRow = db
      .prepare('SELECT name FROM leads WHERE id=? AND project_id=?')
      .get(row.lead_id, row.project_id) as { name: string } | undefined;
    const leadName = leadRow?.name || `Company #${row.lead_id}`;

    db.transaction(() => {
      const delivery = db
        .prepare(
          `SELECT status,message_id FROM email_deliveries
        WHERE project_id=? AND lead_id=? AND delivery_key=?`,
        )
        .get(row.project_id, row.lead_id, `scheduled:${row.id}`) as
        { status: string; message_id: number | null } | undefined;
      if (delivery?.status === 'SENT') {
        finish(row, delivery.message_id, stamp);
        return;
      }
      if (delivery && ['UNKNOWN', 'SENDING'].includes(delivery.status)) {
        db.prepare(
          `UPDATE scheduled_emails SET blocked_reason='Delivery unconfirmed. Check the mailbox before contacting again.'
          WHERE project_id=? AND id=? AND status='SENDING' AND blocked_reason=''`,
        ).run(row.project_id, row.id);
        return;
      }
      // Erasure during DNS resolution invalidates this claim. Never copy the old address back.
      if (
        db
          .prepare(
            "UPDATE scheduled_emails SET status='CANCELLED',updated_at=? WHERE id=? AND project_id=? AND to_email='' AND status='SENDING'",
          )
          .run(stamp, row.id, row.project_id).changes
      )
        return;
      const changed = db
        .prepare(
          `UPDATE scheduled_emails
         SET status='BLOCKED', blocked_reason=?, updated_at=?
         WHERE id=? AND project_id=? AND status='SENDING' AND revision=?`,
        )
        .run(cleanReason, stamp, row.id, row.project_id, row.revision);
      if (!changed.changes) return;
      if (leadRow && row.to_email) {
        writeDraftForBlocked(db, row, cleanReason, stamp);
        notifyLead(
          db,
          row.project_id,
          row.lead_id,
          'email',
          `Scheduled email could not be sent (${leadName}): ${cleanReason}`,
          row.account_id,
        );
      }
      audit(
        db,
        row.project_id,
        'System',
        'email.schedule_blocked',
        `Scheduled email #${row.id} for lead #${row.lead_id} blocked.`,
      );
    })();
  }

  function finish(row: ScheduledRow, messageId: number | null, stamp: string) {
    db.prepare(
      `UPDATE scheduled_emails SET status='SENT', sent_message_id=?, blocked_reason='', updated_at=?
      WHERE id=? AND project_id=? AND status='SENDING'`,
    ).run(messageId, stamp, row.id, row.project_id);
  }

  type Sender = { account: User; project: Project };
  function senderFor(row: ScheduledRow): Sender {
    const account = db
      .prepare(
        'SELECT id,username,name,role FROM accounts WHERE id=? AND active=1 AND removed_at IS NULL',
      )
      .get(row.account_id) as User | undefined;
    if (!account) {
      throw new HttpError(409, 'The sender account is no longer active.');
    }
    if (account.role === 'sales') {
      throw new HttpError(409, 'The sender can no longer send outreach emails.');
    }

    let project: Project;
    try {
      project = projectForWork(db, row.project_id, account);
    } catch {
      throw new HttpError(409, 'The sender no longer has access to this project.');
    }
    if (project.archived_at) {
      throw new HttpError(409, 'This project is archived.');
    }

    return { account, project };
  }

  function verifySender(row: ScheduledRow, cache?: Map<number, Sender>) {
    const sender = cache?.get(row.account_id) ?? senderFor(row);
    cache?.set(row.account_id, sender);
    const { project, account } = sender;
    let lead: Lead;
    try {
      lead = getLead(db, project, row.lead_id);
    } catch {
      throw new HttpError(404, 'This company was removed.');
    }
    if ((lead as Lead & { archived_at?: string | null }).archived_at) {
      throw new HttpError(409, 'This company is archived. Restore it before emailing it.');
    }

    approvedTemplate(db, project.id, account, row);
    // Gate 1: qualified stage gate.
    assertOutreachAllowed(db, project.id, lead.id);

    // Gate 2: brand consistency check before picking mailbox.
    const currentBrandId = leadEffectiveBrandId(db, lead);
    if (row.brand_id !== null && currentBrandId !== row.brand_id) {
      throw new HttpError(
        409,
        'This company changed brand before send time. Review the draft before sending.',
      );
    }

    // Gate 3: recipient still valid on this company.
    const { recipient, context } = withMessageFields(row, () => scheduledRecipient(db, lead, row));
    if (!recipient.saved) {
      throw new HttpError(
        409,
        'This recipient address is no longer on the company contact record.',
      );
    }

    if (lead.revision !== row.lead_revision)
      throw new HttpError(409, 'Lead details changed. Review the message again.');
    if (
      row.ai_origin &&
      (!row.ai_approved_at ||
        row.ai_approved_by_id !== row.account_id ||
        row.approval_hash !== snapshot(scheduledDocument(row), recipient))
    )
      throw new HttpError(409, 'Review and approve this AI draft.');
    if (row.assistant_sender_hash) checkAssistantRecipient(lead, account);
    return { project, lead, account, recipient, context };
  }

  async function processOne(row: ScheduledRow, timeMs: number) {
    try {
      const { project, lead, account, recipient, context } = verifySender(row);
      const checkHours = () => {
        const now = Math.max(timeMs, clock());
        const zone = row.recipient_zone || recipientZone(lead.country);
        const slot = !row.reply_to_message_id
          ? contactDeliverySlot(
              db,
              project.id,
              lead.id,
              recipientKey(row.to_email),
              now,
              zone,
              'scheduled',
            )
          : nextWorkingSlot(now, zone);
        if (slot > now) throw new DeliveryHold('Outside recipient working hours.', slot);
      };
      checkHours();
      // Rebuild and check the current message before reserving a delivery.
      const attachmentIds = parseJsonArray<number>(row.attachment_ids_json);
      const followups = parseJsonArray<string>(row.followups_json);
      const prepared = buildAndValidateMessage({
        project,
        lead,
        actor: account,
        to: row.to_email,
        shortSignature: row.short_signature,
        recipient,
        context,
        subject: row.subject,
        previewText: row.preview_text,
        html: row.html,
        body: row.body,
        attachmentIds,
        replyToMessageId: row.reply_to_message_id,
        funnelId: row.funnel_id,
        scheduledId: row.id,
        followups: followups.length ? followups : undefined,
        firstSendMs: Math.max(row.scheduled_for, timeMs),
        nowMs: timeMs,
      });

      if (
        row.assistant_sender_hash &&
        senderDetails(prepared).senderHash !== row.assistant_sender_hash
      )
        throw new HttpError(409, 'The confirmed sender changed. Review the message again.');
      const msgId = await outreach.send({
        replyId: row.reply_to_message_id,
        approval: row.delivery_approval,
        shortSignature: prepared.shortSignature,
        deliveryKey: `scheduled:${row.id}`,
        contactId: recipient.contact_id,
        templateId: row.template_id,
        templateRevision: row.template_revision,
        recipientZone: row.recipient_zone,
        projectId: project.id,
        leadId: lead.id,
        actor: account.name,
        sentByAccountId: account.id,
        actorId: account.id,
        kind: prepared.mailKind,
        config: prepared.picked.config,
        to: prepared.to,
        subject: prepared.subject,
        text: prepared.built.text,
        html: prepared.built.html,
        inReplyTo: prepared.inReplyTo,
        files: prepared.files,
        nowMs: timeMs,
        sequenceOpens: prepared.plan
          ? { enabled: prepared.plan.funnel.track_opens, enrollmentId: 0, step: 0 }
          : undefined,
        beforeSend: () => {
          if (
            !db
              .prepare(
                "SELECT 1 FROM scheduled_emails WHERE id=? AND project_id=? AND revision=? AND status='SENDING'",
              )
              .get(row.id, row.project_id, row.revision)
          )
            throw new HttpError(409, 'Scheduled email changed before delivery.');
          checkHours();
          const current = verifySender(row);
          const mailbox = db
            .prepare('SELECT brand_id, owner_id FROM mailboxes WHERE id=? AND project_id=?')
            .get(prepared.picked.mailbox_id, project.id) as
            { brand_id: number; owner_id: number | null } | undefined;
          if (
            !mailbox ||
            mailbox.brand_id !== prepared.brandId ||
            (prepared.mailKind !== 'reply' &&
              current.account.role !== 'admin' &&
              mailbox.owner_id !== null &&
              mailbox.owner_id !== current.account.id)
          )
            throw new HttpError(409, 'Mailbox no longer available.');
        },
      });

      db.transaction(() => finish(row, msgId, new Date(timeMs).toISOString()))();

      if (prepared.plan) {
        try {
          funnels.startCampaign(
            project,
            prepared.plan,
            account,
            prepared.picked.mailbox_id,
            msgId,
          );
        } catch {
          // Email already sent; never undo SENT status if follow-up start fails.
        }
      }
    } catch (err) {
      if (err instanceof DeliveryHold) {
        db.prepare(
          `UPDATE scheduled_emails SET status='SCHEDULED',updated_at=?,
          original_scheduled_for=CASE WHEN ? IS NULL THEN original_scheduled_for ELSE COALESCE(original_scheduled_for, scheduled_for) END,
          scheduled_for=COALESCE(?,scheduled_for),revision=revision+1
          WHERE project_id=? AND id=? AND revision=? AND status='SENDING'`,
        ).run(
          new Date(timeMs).toISOString(),
          err.resumeAt ?? null,
          err.resumeAt ?? null,
          row.project_id,
          row.id,
          row.revision,
        );
        return;
      }
      const reason =
        err instanceof HttpError
          ? err.message
          : 'The scheduled email could not be sent right now. Review and send from Drafts.';
      blockScheduled(row, reason, timeMs);
    }
  }

  async function tick(time = clock()) {
    if (running) return;
    running = true;
    try {
      // Recover stale SENDING rows (>10 minutes old) against the durable delivery ledger.
      outreach.recover(time);
      const staleCutoff = new Date(time - 10 * 60_000).toISOString();
      const staleRows = db
        .prepare(
          "SELECT s.* FROM scheduled_emails s JOIN projects p ON p.id=s.project_id WHERE s.status='SENDING' AND s.updated_at < ? AND p.archived_at IS NULL",
        )
        .all(staleCutoff) as ScheduledRow[];
      for (const stale of staleRows) {
        blockScheduled(
          stale,
          'Delivery was interrupted before confirmation. Check sent mail before trying again.',
          time,
        );
      }

      const due = db
        .prepare(
          `SELECT s.id,s.project_id,s.revision,s.scheduled_for
           FROM scheduled_emails s
           JOIN projects p ON p.id = s.project_id
           WHERE s.status='SCHEDULED' AND s.scheduled_for <= ?
           AND NOT EXISTS (SELECT 1 FROM leads held WHERE held.project_id=s.project_id AND held.id=s.lead_id AND held.outreach_hold IS NOT NULL) AND p.archived_at IS NULL AND ${inboxHealthySql('s.project_id')}
           ORDER BY s.scheduled_for ASC, s.id ASC
           LIMIT 50`,
        )
        .all(time) as Pick<ScheduledRow, 'id' | 'project_id' | 'revision' | 'scheduled_for'>[];

      const stamp = new Date(time).toISOString();
      for (const row of due) {
        const claimed = db
          .prepare(
            `UPDATE scheduled_emails SET status='SENDING',updated_at=?
              WHERE id=? AND project_id=? AND revision=? AND scheduled_for=? AND scheduled_for<=?
                AND status='SCHEDULED' AND EXISTS(SELECT 1 FROM projects WHERE id=scheduled_emails.project_id AND archived_at IS NULL)
              RETURNING *`,
          )
          .get(stamp, row.id, row.project_id, row.revision, row.scheduled_for, time) as
          ScheduledRow | undefined;
        if (claimed) await processOne(claimed, time);
      }
    } finally {
      running = false;
    }
  }

  function senderDetails(prepared: ReturnType<typeof buildAndValidateMessage>) {
    const { config, mailbox_id } = prepared.picked;
    const from = config.from_name + ' <' + config.from_email + '>';
    const footer = [prepared.signature, ...workspaceFooter(db, config.signature || ''), from]
      .filter(Boolean)
      .join('\n');
    const brand = readBrandName(db, prepared.brandId);
    return {
      from,
      brand,
      footer,
      senderHash: hash(
        JSON.stringify([
          mailbox_id,
          prepared.brandId,
          from,
          footer,
          brand,
          config.copy_to,
          config.reply_to,
          ...(config.signatureDesign ? [config.signatureDesign] : []),
        ]),
      ),
    };
  }
  function checkAssistantRecipient(lead: Lead, user: User) {
    if (user.role === 'sales' || (user.role === 'researcher' && lead.assigned_to !== user.id))
      throw new HttpError(403, 'This company is no longer assigned to you.');
    if (['UNSUBSCRIBED', 'BOUNCED', 'STOPPED'].includes(lead.outreach_status ?? ''))
      throw new HttpError(409, 'Outreach is stopped for this company.');
  }
  function previewEmail(
    project: Project,
    lead: Lead,
    actor: User,
    message: { subject: string; body: string },
  ) {
    checkAssistantRecipient(lead, actor);
    assertOutreachAllowed(db, project.id, lead.id);
    const { target, reason } = outreachAddresses(db, lead);
    if (!target) throw new HttpError(409, reason);
    const prepared = buildAndValidateMessage({
      project,
      lead,
      actor,
      to: target.email,
      recipient: emailRecipient(db, lead, target.email, targetContactId(lead, target)),
      subject: message.subject,
      body: message.body,
      html: '',
      previewText: '',
      attachmentIds: [],
      nowMs: clock(),
    });
    if (
      prepared.subject !== message.subject ||
      prepared.built.text !== message.body ||
      /\{\{/.test(message.subject + message.body)
    )
      throw new HttpError(400, 'Use final text without merge fields.');
    return senderDetails(prepared);
  }

  // Only the server-side Confirm flow can supply the reviewed sender fingerprint.
  function scheduleEmail(
    project: Project,
    lead: Lead,
    user: User,
    body: unknown,
    confirmedSender?: string,
  ) {
    assertOutreachAllowed(db, project.id, lead.id);
    if ((lead as Lead & { archived_at?: string | null }).archived_at) {
      throw new HttpError(409, 'This lead is archived. Restore it before emailing it.');
    }
    const input = scheduleSchema.parse(body ?? {});

    const nowMs = clock();
    const zone = recipientZone(lead.country);
    let scheduledForMs =
      input.contacts && input.scheduled_for === 'next'
        ? nextWorkingSlot(nowMs + 60_000, zone)
        : parseScheduledForMs(input.scheduled_for);
    const firstTime = validateSendLaterTime(scheduledForMs, nowMs, lead.country);
    if (!firstTime.ok) throw new HttpError(400, firstTime.error);

    const sanitizedHtml =
      input.html !== undefined ? sanitizeEmailHtml(input.html, { projectId: project.id }) : '';
    if (!sanitizedHtml && !input.body.trim()) {
      throw new HttpError(400, 'Write the message before scheduling.');
    }

    const tpl = approvedTemplate(db, project.id, user, input);
    const resolvedTemplateId = tpl?.id ?? null;
    const resolvedTemplateRevision = tpl?.revision ?? null;
    const stamp = new Date(nowMs).toISOString();
    const id = db
      .transaction(() => {
        const request = submission(db, project.id, lead.id, user.id, 'schedule', input);
        if (request.previous) return request.previous;
        const selected = messageRecipients(db, lead, input);
        const document = {
          ...input,
          subject: input.subject.replace(/[\r\n]+/g, ' ').trim(),
          html: sanitizedHtml,
          template_revision: resolvedTemplateRevision,
        };
        if (!confirmedSender && !input.reviewed && needsPreview(db, project.id, lead.id, user.id, document))
          throw new HttpError(409, approvalReason);
        const aiApprovedAt = confirmedSender
          ? stamp
          : checkApproval(db, project.id, lead.id, user.id, document, selected);
        let firstId = 0;
        if (input.reviewed && input.reviewed.length !== selected.length)
          throw new HttpError(409, approvalReason);
        for (const [index,recipient] of selected.entries()) {
          if (firstId) scheduledForMs = nextContactSlot(scheduledForMs, zone);
          const timeCheck = firstId
            ? validateSendLaterTime(scheduledForMs, nowMs, lead.country)
            : firstTime;
          if (!timeCheck.ok) throw new HttpError(400, timeCheck.error);
          // Pre-check recipient suppression / 3-email cap and all email guards now.
          const to = assertAddress(recipient.contact_email, 'The recipient address');
          requireSavedRecipient(recipient);
          const prepared = buildAndValidateMessage({
            project,
            lead,
            recipient,
            actor: user,
            to,
            subject: input.subject,
            previewText: input.preview_text,
            html: sanitizedHtml,
            body: input.body,
            attachmentIds: input.attachment_ids,
            replyToMessageId: input.reply_to_message_id,
            funnelId: input.funnel_id,
            followups: input.followups?.length ? input.followups : undefined,
            firstSendMs: scheduledForMs,
            nowMs,
          });

          if (input.reviewed && input.reviewed[index] !== prepared.approval)
            throw new HttpError(409, approvalReason);
          if (confirmedSender && senderDetails(prepared).senderHash !== confirmedSender)
            throw new HttpError(409, 'The sender changed. Review the email again.');

          // At delivery each row must still match its own portion of the approved draft.
          const message = { ...document, contacts: undefined, contact_id: recipient.contact_id, to };
          const aiOrigin = Boolean(aiApprovedAt);
          const aiApprovedBy = aiOrigin ? user.id : null;
          const insertedId = Number(
            db
              .prepare(
                `INSERT INTO scheduled_emails (
              contact_id, project_id, lead_id, account_id, created_by, to_email, subject, preview_text,
              html, body, attachment_ids_json, funnel_id, followups_json,
              template_id, template_revision, reply_to_message_id, lead_revision, brand_id,
              scheduled_for, recipient_tz_label, recipient_zone, status, blocked_reason,
              ai_origin, ai_approved_at, ai_approved_by_id, approval_hash,delivery_approval,short_signature,assistant_sender_hash,created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'SCHEDULED','',?,?,?,?,?,?,?,?,?)`,
              )
              .run(
                recipient.contact_id,
                project.id,
                lead.id,
                user.id,
                user.name,
                to,
                document.subject,
                input.preview_text,
                sanitizedHtml,
                input.body,
                JSON.stringify(input.attachment_ids),
                input.funnel_id ?? null,
                JSON.stringify(input.followups ?? []),
                resolvedTemplateId,
                resolvedTemplateRevision,
                input.reply_to_message_id ?? null,
                lead.revision,
                prepared.brandId,
                scheduledForMs,
                timeCheck.timezoneLabel,
                timeCheck.zone,
                aiOrigin ? 1 : 0,
                aiApprovedAt,
                aiApprovedBy,
                aiOrigin ? snapshot(message, recipient) : null,
                prepared.approval,
                Number(prepared.shortSignature),
                confirmedSender ?? null,
                stamp,
                stamp,
              ).lastInsertRowid,
          );
          audit(
            db,
            project.id,
            user.name,
            'email.scheduled',
            `Scheduled email #${insertedId} for lead #${lead.id} at ${new Date(scheduledForMs).toISOString()}.`,
            user.id,
          );
          firstId ||= insertedId;
        }
        if (input.clear_draft) {
          const current = savedDraft(db, project.id, lead.id, user.id);
          if (
            (input.draft_revision !== undefined && input.draft_revision !== current.revision) ||
            (current.document && snapshot(current.document) !== snapshot(document))
          )
            throw new HttpError(409, 'The draft changed. Reload it before scheduling.');
          db.prepare(
            'DELETE FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=? AND revision=?',
          ).run(project.id, lead.id, user.id, current.revision);
        }
        request.record(firstId);
        return firstId;
      })
      .immediate();

    const created = db
      .prepare(
        `SELECT s.*, l.name AS lead_name, l.country AS lead_country
         FROM scheduled_emails s
         LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
         WHERE s.id=? AND s.project_id=? AND s.lead_id=? AND s.account_id=?`,
      )
      .get(id, project.id, lead.id, user.id) as ScheduledRow | undefined;
    if (!created) throw new HttpError(409, 'The scheduled message is no longer available.');
    return serializeScheduled(db, created);
  }

  function cancelScheduled(project: Project, user: User, id: number, body: unknown) {
    const existing = db
      .prepare('SELECT * FROM scheduled_emails WHERE id=? AND project_id=?')
      .get(id, project.id) as ScheduledRow | undefined;
    if (!existing) throw new HttpError(404, 'Scheduled email not found.');
    if (user.role !== 'admin' && existing.account_id !== user.id) {
      throw new HttpError(403, 'You can only cancel your own scheduled emails.');
    }
    if (existing.status !== 'SCHEDULED') {
      throw new HttpError(409, 'Only scheduled emails waiting to send can be cancelled.');
    }
    const input = cancelSchema.parse(body ?? {});
    const stamp = new Date(clock()).toISOString();

    let restored = false;
    db.transaction(() => {
      const changed = db
        .prepare(
          "UPDATE scheduled_emails SET status='CANCELLED', updated_at=? WHERE id=? AND project_id=? AND status='SCHEDULED' AND revision=?",
        )
        .run(stamp, id, project.id, input.revision ?? existing.revision).changes;
      if (!changed) {
        throw new HttpError(409, 'This email has already started sending.');
      }
      if (input.restore_draft) {
        restored = writeDraftForBlocked(db, existing, '', stamp);
      }
      audit(
        db,
        project.id,
        user.name,
        'email.schedule_cancelled',
        `Cancelled scheduled email #${id} for lead #${existing.lead_id}.`,
        user.id,
      );
    })();

    const updated = db
      .prepare(
        `SELECT s.*, l.name AS lead_name, l.country AS lead_country
           FROM scheduled_emails s
           LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
           WHERE s.id=? AND s.project_id=?`,
      )
      .get(id, project.id) as ScheduledRow;
    return { ...serializeScheduled(db, updated), restored };
  }

  function install(app: Express) {
    const scopeLead = (projectId: unknown, leadId: unknown, user: User) => {
      const project = getProject(db, positiveId(projectId), user);
      return { project, lead: getLead(db, project, positiveId(leadId)) };
    };

    /** Explicitly approves an AI-generated draft in the composer so it may be scheduled. */
    app.post('/api/projects/:projectId/leads/:leadId/email/draft/approve', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot approve outreach drafts.');
      }
      const { project, lead } = scopeLead(req.params.projectId, req.params.leadId, req.user);
      assertOutreachAllowed(db, project.id, lead.id);
      const { revision, recipient_details } = z
        .object({
          revision: z.number().int().positive(),
          recipient_details: z.string().max(64).default(''),
        })
        .strict()
        .parse(req.body);
      const draft = savedDraft(db, project.id, lead.id, req.user.id);
      const stamp = new Date(clock()).toISOString();
      if (!draft.document || draft.revision !== revision || !draft.ai_unapproved)
        throw new HttpError(409, 'Reload the current AI draft before approving.');
      const selected = messageRecipients(db, lead, draft.document);
      if (recipient_details !== recipientDetails(selected))
        throw new HttpError(
          409,
          'The contact’s details changed after this preview, or this page is out of date. Read the updated preview, then approve. If this repeats, reload the page.',
        );
      const changed = db
        .prepare(
          `UPDATE email_drafts SET ai_unapproved=0,ai_approved_at=?,approval_hash=?,updated_at=?
         WHERE project_id=? AND lead_id=? AND account_id=? AND revision=?
           AND (ai_unapproved=1 OR ai_approved_at IS NOT NULL) AND document_json=?`,
        )
        .run(
          stamp,
          snapshot(draft.document, selected),
          stamp,
          project.id,
          lead.id,
          req.user.id,
          revision,
          JSON.stringify(draft.document),
        );
      if (!changed.changes) throw new HttpError(409, 'Draft changed. Review again.');
      endGeneration(db, project.id, lead.id, req.user.id);
      audit(
        db,
        project.id,
        req.user.name,
        'email.draft_approved',
        `Approved AI draft for lead #${lead.id}.`,
        req.user.id,
      );
      res.json({ ai_unapproved: false, ai_approved_at: stamp });
    });

    /** Schedule an outreach email for a future time in the recipient's working hours. */
    app.post('/api/projects/:projectId/leads/:leadId/email/schedule', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot schedule outreach emails.');
      }
      const { project, lead } = scopeLead(req.params.projectId, req.params.leadId, req.user);
      res.status(201).json(scheduleEmail(project, lead, req.user, req.body));
    });

    function outboxItem(row: ScheduledRow, cache: Map<number, Sender>) {
      const item = serializeScheduled(db, row);
      if (item.contact_locked || row.status !== 'SCHEDULED') return item;
      try {
        const { project, lead, account, recipient, context } = verifySender(row, cache);
        const prepared = buildAndValidateMessage({
          context,
          metadataOnly: true,
          shortSignature: row.short_signature,
          project,
          lead,
          actor: account,
          to: row.to_email,
          recipient,
          subject: row.subject,
          previewText: row.preview_text,
          html: row.html,
          body: row.body,
          attachmentIds: parseJsonArray<number>(row.attachment_ids_json),
          replyToMessageId: row.reply_to_message_id,
          nowMs: clock(),
        });
        if (prepared.approval !== row.delivery_approval) item.blocked_reason = approvalReason;
      } catch (error) {
        item.blocked_reason =
          error instanceof HttpError
            ? error.message
            : 'Review this scheduled email before sending.';
      }
      return item;
    }

    /** Project Outbox: list scheduled, blocked, sent, or cancelled emails. */
    app.get('/api/projects/:projectId/outbox', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot view the outreach Outbox.');
      }
      const project = projectForWork(db, positiveId(req.params.projectId), req.user);
      const rawStatus =
        typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : 'SCHEDULED';
      const leadId =
        req.query.lead_id !== undefined && String(req.query.lead_id).trim() !== ''
          ? positiveId(req.query.lead_id)
          : null;

      const clauses = ['s.project_id=?'];
      const args: unknown[] = [project.id];
      if (leadId !== null) {
        clauses.push('s.lead_id=?');
        args.push(leadId);
      }
      if (req.user.role !== 'admin') {
        clauses.push('s.account_id=?');
        args.push(req.user.id);
      }

      const scope = clauses.join(' AND ');
      if (
        rawStatus !== 'ALL' &&
        !(scheduledEmailStatuses as readonly string[]).includes(rawStatus)
      ) {
        throw new HttpError(400, 'Invalid Outbox status filter.');
      }
      const rows = db
        .prepare(
          `SELECT s.*, l.name AS lead_name, l.country AS lead_country
           FROM scheduled_emails s
           LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
           WHERE ${scope} ${rawStatus === 'ALL' ? '' : 'AND s.status=?'}
           ORDER BY s.scheduled_for ASC, s.id DESC
           LIMIT 200`,
        )
        .all(...args, ...(rawStatus === 'ALL' ? [] : [rawStatus])) as ScheduledRow[];

      const countRows = db
        .prepare(
          `SELECT status, COUNT(*) AS n
           FROM scheduled_emails s
           WHERE ${scope}
           GROUP BY status`,
        )
        .all(...args) as Array<{
        status: string;
        n: number;
      }>;
      const counts: Record<string, number> = {
        SCHEDULED: 0,
        SENDING: 0,
        SENT: 0,
        BLOCKED: 0,
        CANCELLED: 0,
      };
      for (const c of countRows) counts[c.status] = c.n;

      const senders = new Map<number, Sender>();
      res.json({
        items: rows.map((row) => ({
          ...outboxItem(row, senders),
          can_restore: !!row.to_email && row.account_id === req.user.id,
        })),
        counts,
      });
    });

    /** Edit or reschedule a SCHEDULED email in the Outbox. */
    app.put('/api/projects/:projectId/outbox/:id', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot edit scheduled emails.');
      }
      const project = projectForWork(db, positiveId(req.params.projectId), req.user);
      const id = positiveId(req.params.id);
      const existing = db
        .prepare('SELECT * FROM scheduled_emails WHERE id=? AND project_id=?')
        .get(id, project.id) as ScheduledRow | undefined;
      if (!existing) throw new HttpError(404, 'Scheduled email not found.');
      if (req.user.role !== 'admin' && existing.account_id !== req.user.id) {
        throw new HttpError(403, 'You can only edit your own scheduled emails.');
      }
      if (existing.status !== 'SCHEDULED') {
        throw new HttpError(409, 'Only scheduled emails waiting to send can be edited.');
      }

      const input = editScheduledSchema.parse(req.body ?? {});
      const lead = getLead(db, project, existing.lead_id);
      assertOutreachAllowed(db, project.id, lead.id);
      if ((lead as Lead & { archived_at?: string | null }).archived_at) {
        throw new HttpError(409, 'This lead is archived. Restore it before emailing it.');
      }

      const nowMs = clock();
      const nextScheduledFor =
        input.scheduled_for !== undefined
          ? parseScheduledForMs(input.scheduled_for)
          : existing.scheduled_for;
      const timeCheck = validateSendLaterTime(nextScheduledFor, nowMs, lead.country);
      if (!timeCheck.ok) {
        throw new HttpError(400, timeCheck.error);
      }

      const nextTo = assertAddress(input.to ?? existing.to_email, 'The recipient address');
      const sameAddress = nextTo.toLowerCase() === existing.to_email.toLowerCase();
      const recipient = emailRecipient(
        db, lead, nextTo, input.contact_id ?? (sameAddress ? existing.contact_id : null),
      );
      const nextSubject = (input.subject ?? existing.subject).replace(/[\r\n]+/g, ' ').trim();
      const nextPreview = input.preview_text ?? existing.preview_text;
      const nextHtml =
        input.html !== undefined
          ? sanitizeEmailHtml(input.html, { projectId: project.id })
          : existing.html;
      const nextBody = input.body ?? existing.body;
      const nextAttachmentIds =
        input.attachment_ids ?? parseJsonArray<number>(existing.attachment_ids_json);
      const nextFunnelId = input.funnel_id !== undefined ? input.funnel_id : existing.funnel_id;
      const nextFollowups = input.followups ?? parseJsonArray<string>(existing.followups_json);

      const original = scheduledDocument(existing);
      const nextDoc = {
        ...original,
        to: nextTo,
        // Resolving a legacy address for validation must not silently change its approval.
        contact_id: sameAddress && input.contact_id === undefined ? existing.contact_id : recipient.contact_id,
        subject: nextSubject,
        html: nextHtml,
        body: nextBody,
        preview_text: nextPreview,
        attachment_ids: nextAttachmentIds,
        funnel_id: nextFunnelId,
        followups: nextFollowups,
      };
      const changedContent = snapshot(nextDoc) !== snapshot(original);
      const { account } = senderFor(existing);
      approvedTemplate(db, project.id, account, existing);
      if (
        changedContent &&
        !input.preview_only &&
        !input.reviewed &&
        (needsPreview(db, project.id, lead.id, account.id, nextDoc) ||
          (account.id !== req.user.id &&
            needsPreview(db, project.id, lead.id, req.user.id, nextDoc)))
      )
        throw new HttpError(409, approvalReason);
      if (
        changedContent &&
        (existing.ai_origin ||
          generatedFlags(db, project.id, lead.id, existing.account_id, nextDoc) ||
          generatedFlags(db, project.id, lead.id, req.user.id, nextDoc))
      )
        throw new HttpError(
          409,
          'Cancel to draft and approve the changed AI message before scheduling.',
        );
      requireSavedRecipient(recipient);
      const prepared = buildAndValidateMessage({
        project,
        lead,
        actor: account,
        to: nextTo,
        shortSignature: existing.short_signature,
        recipient,
        subject: nextSubject,
        previewText: nextPreview,
        html: nextHtml,
        body: nextBody,
        attachmentIds: nextAttachmentIds,
        replyToMessageId: existing.reply_to_message_id,
        funnelId: nextFunnelId,
        scheduledId: existing.id,
        firstSendMs: nextScheduledFor,
        followups: nextFollowups.length ? nextFollowups : undefined,
        nowMs,
      });

      const stamp = new Date(nowMs).toISOString();
      if (input.preview_only) {
        res.json({
          reviewed: prepared.approval,
          to: nextTo,
          subject: prepared.subject,
          text: [prepared.previewText, prepared.built.text, senderDetails(prepared).footer]
            .filter(Boolean)
            .join('\n\n'),
        });
        return;
      }
      if (
        (input.reviewed && input.reviewed !== prepared.approval) ||
        (!input.reviewed && !changedContent && existing.delivery_approval !== prepared.approval)
      )
        throw new HttpError(409, approvalReason);
      const edited = db
        .prepare(
          `UPDATE scheduled_emails
         SET revision=revision+1,delivery_approval=?,short_signature=?,recipient_zone=?,to_email=?,contact_id=?, subject=?, preview_text=?, html=?, body=?, attachment_ids_json=?,
             funnel_id=?, followups_json=?, original_scheduled_for=NULL, scheduled_for=?, recipient_tz_label=?, updated_at=?
         WHERE id=? AND project_id=? AND status='SCHEDULED' AND revision=?`,
        )
        .run(
          prepared.approval,
          Number(prepared.shortSignature),
          timeCheck.zone,
          nextTo,
          nextDoc.contact_id,
          nextSubject,
          nextPreview,
          nextHtml,
          nextBody,
          JSON.stringify(nextAttachmentIds),
          nextFunnelId,
          JSON.stringify(nextFollowups),
          nextScheduledFor,
          timeCheck.timezoneLabel,
          stamp,
          id,
          project.id,
          input.revision ?? existing.revision,
        );
      if (!edited.changes)
        throw new HttpError(409, 'Schedule changed or delivery already started.');
      audit(
        db,
        project.id,
        req.user.name,
        'email.schedule_updated',
        `Updated scheduled email #${id} for lead #${lead.id}.`,
        req.user.id,
      );

      const updated = db
        .prepare(
          `SELECT s.*, l.name AS lead_name, l.country AS lead_country
           FROM scheduled_emails s
           LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
           WHERE s.id=? AND s.project_id=?`,
        )
        .get(id, project.id) as ScheduledRow;
      res.json(serializeScheduled(db, updated));
    });

    // Explicit restore is available only to the sender. Refuse a changed draft.
    app.post('/api/projects/:projectId/outbox/:id/restore', (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      if (req.user.role === 'sales')
        throw new HttpError(403, 'Sales cannot restore outreach drafts.');
      const id = positiveId(req.params.id);
      const { revision } = z
        .object({ revision: z.number().int().nonnegative() })
        .strict()
        .parse(req.body);
      db.transaction(() => {
        const row = db
          .prepare(
            `SELECT * FROM scheduled_emails WHERE project_id=? AND id=? AND account_id=? AND status IN ('BLOCKED','CANCELLED')`,
          )
          .get(project.id, id, req.user.id) as ScheduledRow | undefined;
        if (!row || !row.to_email)
          throw new HttpError(404, 'No recoverable message for this sender.');
        assertStageOpen(db, project.id, row.lead_id);
        if (
          db
            .prepare(
              "SELECT 1 FROM email_deliveries WHERE delivery_key=? AND project_id=? AND status IN ('SENT','UNKNOWN','SENDING')",
            )
            .get('scheduled:' + id, project.id)
        )
          throw new HttpError(409, 'Check delivery history before contacting again.');
        const draft = savedDraft(db, project.id, row.lead_id, req.user.id);
        if (draft.revision !== revision)
          throw new HttpError(409, 'Your draft changed. Review it before replacing it.');
        if (revision)
          db.prepare(
            'DELETE FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=? AND revision=?',
          ).run(project.id, row.lead_id, req.user.id, revision);
        writeDraftForBlocked(
          db,
          row,
          row.blocked_reason,
          new Date(clock()).toISOString(),
          revision,
        );
        audit(
          db,
          project.id,
          req.user.name,
          'email.schedule_restored',
          'Restored scheduled email #' + id,
          req.user.id,
        );
      }).immediate();
      res.json({ restored: true });
    });

    /** Cancel a scheduled email, optionally restoring it to an empty draft slot. */
    app.post('/api/projects/:projectId/outbox/:id/cancel', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot cancel scheduled emails.');
      }
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const id = positiveId(req.params.id);
      res.json(cancelScheduled(project, req.user, id, req.body));
    });
  }

  return { install, tick, previewEmail, scheduleEmail, cancelScheduled };
}
