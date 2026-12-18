import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB, type Secrets } from './database';
import { assertStageOpen } from './gate';
import { assertAddress, renderEmail } from './email';
import { leadEffectiveBrandId, readBrandName } from './brands';
import { pickMailbox } from './mailbox-pick';
import { applyMerge, mergeContext, unfilledPlaceholders } from './email-blocks';
import { renderHtmlEmail, unfilledPlaceholdersInNodes } from './email-html';
import { countImagesInNodes, firstEmailProblems, isFirstEmail } from './first-email-guards';
import { imageLoader, loadFiles } from './email-files';
import { messageIds } from './imap';
import { assertCanContact, recipientKey, type createOutreach, type OutgoingFile } from './outreach';
import type { createFunnels } from './funnels';
import { notifyLead, savedDraft } from './workspace';
import { HttpError, positiveId, requiredText, text } from './validation';
import {
  emailText,
  fileIds,
  hasContent,
  maxEmailHtml,
  parseEmailHtml,
  sanitizeEmailHtml,
  serializeEmailHtml,
} from '../shared/email-html';
import {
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
    ai_origin: z.boolean().default(false),
    ai_approved: z.boolean().default(false),
    clear_draft: z.boolean().default(false),
  })
  .strict();

const editScheduledSchema = z
  .object({
    to: requiredText(200).optional(),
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
    restore_draft: z.boolean().default(false),
  })
  .strict();

interface ScheduledRow {
  id: number;
  project_id: number;
  lead_id: number;
  lead_name?: string;
  lead_country?: string;
  account_id: number;
  created_by: string;
  to_email: string;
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
  scheduled_for: number;
  recipient_tz_label: string;
  status: ScheduledEmailStatus;
  blocked_reason: string;
  sent_message_id: number | null;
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
  return typeof value === 'number' ? Math.round(value) : Date.parse(value);
}

function isRecipientOnLead(db: DB, projectId: number, lead: Lead, email: string): boolean {
  const target = email.trim().toLowerCase();
  if (!target) return false;
  if (lead.contact_email.trim().toLowerCase() === target) return true;
  return Boolean(
    db
      .prepare(
        'SELECT 1 FROM lead_contacts WHERE project_id=? AND lead_id=? AND lower(trim(email))=?',
      )
      .get(projectId, lead.id, target),
  );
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
  return {
    id: row.id,
    project_id: row.project_id,
    lead_id: row.lead_id,
    lead_name: lead.name,
    lead_country: lead.country,
    account_id: row.account_id,
    created_by: row.created_by,
    to_email: row.to_email,
    subject: row.subject,
    preview_text: row.preview_text,
    html: row.html,
    attachment_ids: parseJsonArray<number>(row.attachment_ids_json),
    funnel_id: row.funnel_id,
    followups: parseJsonArray<string>(row.followups_json),
    template_id: row.template_id,
    template_revision: row.template_revision,
    brand_id: row.brand_id,
    brand_name: row.brand_id !== null ? readBrandName(db, row.brand_id) : '',
    scheduled_for: row.scheduled_for,
    scheduled_iso: new Date(row.scheduled_for).toISOString(),
    recipient_tz_label: row.recipient_tz_label,
    status: row.status,
    blocked_reason: row.blocked_reason,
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
) {
  const existing = savedDraft(db, row.project_id, row.lead_id, row.account_id);
  const nextDoc: EmailDraftDocument = {
    to: row.to_email,
    subject: row.subject,
    preview_text: row.preview_text,
    html: row.html,
    attachment_ids: parseJsonArray<number>(row.attachment_ids_json),
    funnel_id: row.funnel_id,
    followups: parseJsonArray<string>(row.followups_json),
    template_id: row.template_id,
    template_revision: row.template_revision,
    blocked_reason: reason,
  };
  db.prepare(
    `INSERT INTO email_drafts
      (project_id,lead_id,account_id,revision,document_json,updated_at,ai_unapproved,ai_approved_at)
     VALUES (?,?,?,?,?,?,0,?)
     ON CONFLICT(project_id,lead_id,account_id) DO UPDATE SET
       revision=excluded.revision,
       document_json=excluded.document_json,
       updated_at=excluded.updated_at`,
  ).run(
    row.project_id,
    row.lead_id,
    row.account_id,
    existing.revision + 1,
    JSON.stringify(nextDoc),
    stamp,
    row.ai_approved_at,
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
    subject: string;
    previewText: string;
    html: string;
    body: string;
    attachmentIds: number[];
    replyToMessageId?: number | null;
    funnelId?: number | null;
    followups?: string[];
    nowMs: number;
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
        | { internet_message_id: string; from_email: string; mailbox_id: number | null }
        | undefined;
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
    const sender = config.from_name || params.actor.name;
    const context = mergeContext(db, params.lead, sender);

    const mergedSubject = applyMerge(params.subject.replace(/[\r\n]+/g, ' ').trim(), context);
    if (mergedSubject.missing.length) {
      throw new HttpError(400, 'Fill missing subject fields: ' + mergedSubject.missing.join(', '));
    }
    const subject = mergedSubject.merged;
    const subjectPlaceholders = unfilledPlaceholders(subject);
    const previewPlaceholders = params.previewText
      ? unfilledPlaceholders(applyMerge(params.previewText, context).merged)
      : [];

    const plan = params.funnelId
      ? funnels.planCampaign(
          params.project,
          params.lead.id,
          params.funnelId,
          to,
          params.followups,
          config,
          sender,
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
            signature: config.signature,
            previewText: params.previewText,
            includeFooter: false,
            images: 'cid',
            loadImages: imageLoader(db, params.project.id),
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
              ...unfilledPlaceholdersInNodes(rendered.nodes),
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
              ...unfilledPlaceholders(body.merged),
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
              fromName: config.from_name,
              fromEmail: config.from_email,
              signature: config.signature,
              leadName: params.lead.name,
              includeFooter: false,
            }),
            text: body.merged,
            bodyText: body.merged,
            bodyHtml: null as string | null,
            inlineImages: 0,
          };
        })();

    if (!params.replyToMessageId && isFirstEmail(db, params.project.id, params.lead.id)) {
      const guardError = firstEmailProblems({
        subject,
        text: built.bodyText,
        html: built.bodyHtml,
        attachments: params.attachmentIds.length,
        inline_images: Math.max(inline.length, built.inlineImages),
        designed: false,
      }).find((problem) => problem.severity === 'error');
      if (guardError) throw new HttpError(400, guardError.message);
    }

    const loaded = loadFiles(
      db,
      params.project.id,
      params.attachmentIds,
      inline.map((file) => file.fileId),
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

    return {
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
      db.prepare(
        `UPDATE scheduled_emails
         SET status='BLOCKED', blocked_reason=?, updated_at=?
         WHERE id=? AND status IN ('SCHEDULED','SENDING')`,
      ).run(cleanReason, stamp, row.id);
      if (leadRow) {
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
        `Scheduled email #${row.id} for lead #${row.lead_id} blocked: ${cleanReason}`,
      );
    })();
  }

  async function processOne(row: ScheduledRow, timeMs: number) {
    try {
      const account = db
        .prepare('SELECT id,username,name,role FROM accounts WHERE id=? AND active=1 AND removed_at IS NULL')
        .get(row.account_id) as User | undefined;
      if (!account) {
        throw new HttpError(409, 'The sender account is no longer active.');
      }
      if (account.role === 'sales') {
        throw new HttpError(409, 'The sender can no longer send outreach emails.');
      }

      let project: Project;
      try {
        project = getProject(db, row.project_id, account);
      } catch {
        throw new HttpError(409, 'The sender no longer has access to this project.');
      }
      if (project.archived_at) {
        throw new HttpError(409, 'This project is archived.');
      }

      let lead: Lead;
      try {
        lead = getLead(db, project, row.lead_id);
      } catch {
        throw new HttpError(404, 'This company was removed.');
      }
      if ((lead as Lead & { archived_at?: string | null }).archived_at) {
        throw new HttpError(409, 'This company is archived. Restore it before emailing it.');
      }

      // Gate 1: qualified stage gate.
      assertStageOpen(db, project.id, lead.id);

      // Gate 2: brand consistency check before picking mailbox.
      const currentBrandId = leadEffectiveBrandId(db, lead);
      if (row.brand_id !== null && currentBrandId !== row.brand_id) {
        throw new HttpError(
          409,
          'This company changed brand before send time. Review the draft before sending.',
        );
      }

      // Gate 3: recipient still valid on this company.
      if (!isRecipientOnLead(db, project.id, lead, row.to_email)) {
        throw new HttpError(
          409,
          'This recipient address is no longer on the company contact record.',
        );
      }

      // Gate 4: suppression & 3-email workspace limit.
      assertCanContact(db, recipientKey(row.to_email));

      // Gate 5: mailbox healthy + daily limit + merge fields + placeholders + first-email guards.
      const attachmentIds = parseJsonArray<number>(row.attachment_ids_json);
      const followups = parseJsonArray<string>(row.followups_json);
      const prepared = buildAndValidateMessage({
        project,
        lead,
        actor: account,
        to: row.to_email,
        subject: row.subject,
        previewText: row.preview_text,
        html: row.html,
        body: row.body,
        attachmentIds,
        replyToMessageId: row.reply_to_message_id,
        funnelId: row.funnel_id,
        followups: followups.length ? followups : undefined,
        nowMs: timeMs,
      });

      const msgId = await outreach.send({
        deliveryKey: `scheduled:${row.id}`,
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
        beforeSend: () => {
          const currentLead = getLead(db, project, lead.id);
          if ((currentLead as Lead & { archived_at?: string | null }).archived_at) {
            throw new HttpError(409, 'This company is archived. Restore it before emailing it.');
          }
          assertStageOpen(db, project.id, currentLead.id);
          if (!isRecipientOnLead(db, project.id, currentLead, row.to_email)) {
            throw new HttpError(
              409,
              'This recipient address is no longer on the company contact record.',
            );
          }
        },
      });

      if (row.template_id !== null) {
        db.prepare('UPDATE email_messages SET template_id=?, template_revision=? WHERE id=?').run(
          row.template_id,
          row.template_revision ?? 1,
          msgId,
        );
      }

      db.prepare(
        `UPDATE scheduled_emails
         SET status='SENT', sent_message_id=?, blocked_reason='', updated_at=?
         WHERE id=?`,
      ).run(msgId, new Date(timeMs).toISOString(), row.id);

      if (prepared.plan) {
        try {
          funnels.startCampaign(project, prepared.plan, account, prepared.picked.mailbox_id);
        } catch {
          // Email already sent; never undo SENT status if follow-up start fails.
        }
      }
    } catch (err) {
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
      // Recover stale SENDING rows (>10 minutes old) to BLOCKED so nothing stays stuck.
      const staleCutoff = new Date(time - 10 * 60_000).toISOString();
      const staleRows = db
        .prepare("SELECT * FROM scheduled_emails WHERE status='SENDING' AND updated_at < ?")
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
          `SELECT s.*
           FROM scheduled_emails s
           JOIN projects p ON p.id = s.project_id
           WHERE s.status='SCHEDULED' AND s.scheduled_for <= ? AND p.archived_at IS NULL
           ORDER BY s.scheduled_for ASC, s.id ASC
           LIMIT 50`,
        )
        .all(time) as ScheduledRow[];

      const stamp = new Date(time).toISOString();
      for (const row of due) {
        const claimed = db
          .prepare(
            "UPDATE scheduled_emails SET status='SENDING', updated_at=? WHERE id=? AND status='SCHEDULED'",
          )
          .run(stamp, row.id);
        if (!claimed.changes) continue;
        await processOne(row, time);
      }
    } finally {
      running = false;
    }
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
      assertStageOpen(db, project.id, lead.id);
      const existing = db
        .prepare(
          'SELECT revision FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?',
        )
        .get(project.id, lead.id, req.user.id) as { revision: number } | undefined;
      if (!existing) {
        throw new HttpError(404, 'No saved draft found to approve.');
      }
      const stamp = new Date(clock()).toISOString();
      db.prepare(
        `UPDATE email_drafts
         SET ai_unapproved=0, ai_approved_at=?, updated_at=?
         WHERE project_id=? AND lead_id=? AND account_id=?`,
      ).run(stamp, stamp, project.id, lead.id, req.user.id);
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
      assertStageOpen(db, project.id, lead.id);
      if ((lead as Lead & { archived_at?: string | null }).archived_at) {
        throw new HttpError(409, 'This lead is archived. Restore it before emailing it.');
      }
      const input = scheduleSchema.parse(req.body ?? {});

      // AI draft approval gate: never schedule an unapproved AI draft.
      const draftMeta = db
        .prepare(
          'SELECT ai_unapproved, ai_approved_at FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?',
        )
        .get(project.id, lead.id, req.user.id) as
        | { ai_unapproved: number; ai_approved_at: string | null }
        | undefined;
      if ((input.ai_origin && !input.ai_approved) || draftMeta?.ai_unapproved === 1) {
        throw new HttpError(409, 'Open and approve this AI draft before scheduling it.');
      }

      const nowMs = clock();
      const scheduledForMs = parseScheduledForMs(input.scheduled_for);
      const timeCheck = validateSendLaterTime(scheduledForMs, nowMs, lead.country);
      if (!timeCheck.ok) {
        throw new HttpError(400, timeCheck.error);
      }

      const sanitizedHtml =
        input.html !== undefined ? sanitizeEmailHtml(input.html, { projectId: project.id }) : '';
      if (!sanitizedHtml && !input.body.trim()) {
        throw new HttpError(400, 'Write the message before scheduling.');
      }

      let resolvedTemplateId: number | null = null;
      let resolvedTemplateRevision: number | null = null;
      if (input.template_id) {
        const tplRow = db
          .prepare('SELECT id, revision FROM project_email_templates WHERE id=? AND project_id=?')
          .get(input.template_id, project.id) as { id: number; revision: number } | undefined;
        if (!tplRow) throw new HttpError(400, 'Selected template was not found in this project.');
        resolvedTemplateId = tplRow.id;
        resolvedTemplateRevision = input.template_revision ?? tplRow.revision ?? 1;
      }

      // Pre-check recipient suppression / 3-email cap and all email guards now.
      const to = assertAddress(input.to, 'The recipient address');
      assertCanContact(db, recipientKey(to));
      const prepared = buildAndValidateMessage({
        project,
        lead,
        actor: req.user,
        to,
        subject: input.subject,
        previewText: input.preview_text,
        html: sanitizedHtml,
        body: input.body,
        attachmentIds: input.attachment_ids,
        replyToMessageId: input.reply_to_message_id,
        funnelId: input.funnel_id,
        followups: input.followups,
        nowMs,
      });

      const stamp = new Date(nowMs).toISOString();
      const aiOrigin = input.ai_origin || Boolean(draftMeta?.ai_approved_at);
      const aiApprovedAt = aiOrigin ? draftMeta?.ai_approved_at || stamp : null;
      const aiApprovedBy = aiOrigin ? req.user.id : null;

      const id = db.transaction(() => {
        const insertedId = Number(
          db
            .prepare(
              `INSERT INTO scheduled_emails (
                project_id, lead_id, account_id, created_by, to_email, subject, preview_text,
                html, body, attachment_ids_json, funnel_id, followups_json,
                template_id, template_revision, reply_to_message_id, lead_revision, brand_id,
                scheduled_for, recipient_tz_label, status, blocked_reason,
                ai_origin, ai_approved_at, ai_approved_by_id, created_at, updated_at
              ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'SCHEDULED','',?,?,?,?,?)`,
            )
            .run(
              project.id,
              lead.id,
              req.user.id,
              req.user.name,
              to,
              input.subject.replace(/[\r\n]+/g, ' ').trim(),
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
              aiOrigin ? 1 : 0,
              aiApprovedAt,
              aiApprovedBy,
              stamp,
              stamp,
            ).lastInsertRowid,
        );
        if (input.clear_draft) {
          db.prepare(
            'DELETE FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?',
          ).run(project.id, lead.id, req.user.id);
        }
        audit(
          db,
          project.id,
          req.user.name,
          'email.scheduled',
          `Scheduled email #${insertedId} for lead #${lead.id} at ${new Date(scheduledForMs).toISOString()}.`,
          req.user.id,
        );
        return insertedId;
      })();

      const created = db
        .prepare(
          `SELECT s.*, l.name AS lead_name, l.country AS lead_country
           FROM scheduled_emails s
           LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
           WHERE s.id=?`,
        )
        .get(id) as ScheduledRow;
      res.status(201).json(serializeScheduled(db, created));
    });

    /** Project Outbox: list scheduled, blocked, sent, or cancelled emails. */
    app.get('/api/projects/:projectId/outbox', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot view the outreach Outbox.');
      }
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const rawStatus =
        typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : 'SCHEDULED';
      const leadId =
        req.query.lead_id !== undefined && String(req.query.lead_id).trim() !== ''
          ? positiveId(req.query.lead_id)
          : null;

      const clauses = ['s.project_id=?'];
      const args: unknown[] = [project.id];
      if (rawStatus !== 'ALL') {
        if (!(scheduledEmailStatuses as readonly string[]).includes(rawStatus)) {
          throw new HttpError(400, 'Invalid Outbox status filter.');
        }
        clauses.push('s.status=?');
        args.push(rawStatus);
      }
      if (leadId !== null) {
        clauses.push('s.lead_id=?');
        args.push(leadId);
      }
      if (req.user.role !== 'admin') {
        clauses.push('s.account_id=?');
        args.push(req.user.id);
      }

      const rows = db
        .prepare(
          `SELECT s.*, l.name AS lead_name, l.country AS lead_country
           FROM scheduled_emails s
           LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY s.scheduled_for ASC, s.id DESC
           LIMIT 200`,
        )
        .all(...args) as ScheduledRow[];

      const countRows = db
        .prepare(
          `SELECT status, COUNT(*) AS n
           FROM scheduled_emails
           WHERE project_id=? ${req.user.role !== 'admin' ? 'AND account_id=?' : ''}
           GROUP BY status`,
        )
        .all(...(req.user.role !== 'admin' ? [project.id, req.user.id] : [project.id])) as Array<{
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

      res.json({
        items: rows.map((row) => serializeScheduled(db, row)),
        counts,
      });
    });

    /** Edit or reschedule a SCHEDULED email in the Outbox. */
    app.put('/api/projects/:projectId/outbox/:id', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot edit scheduled emails.');
      }
      const project = getProject(db, positiveId(req.params.projectId), req.user);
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
      assertStageOpen(db, project.id, lead.id);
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
      const nextSubject = (input.subject ?? existing.subject).replace(/[\r\n]+/g, ' ').trim();
      const nextPreview = input.preview_text ?? existing.preview_text;
      const nextHtml =
        input.html !== undefined
          ? sanitizeEmailHtml(input.html, { projectId: project.id })
          : existing.html;
      const nextBody = input.body ?? existing.body;
      const nextAttachmentIds =
        input.attachment_ids ?? parseJsonArray<number>(existing.attachment_ids_json);
      const nextFunnelId =
        input.funnel_id !== undefined ? input.funnel_id : existing.funnel_id;
      const nextFollowups =
        input.followups ?? parseJsonArray<string>(existing.followups_json);

      assertCanContact(db, recipientKey(nextTo));
      buildAndValidateMessage({
        project,
        lead,
        actor: req.user,
        to: nextTo,
        subject: nextSubject,
        previewText: nextPreview,
        html: nextHtml,
        body: nextBody,
        attachmentIds: nextAttachmentIds,
        replyToMessageId: existing.reply_to_message_id,
        funnelId: nextFunnelId,
        followups: nextFollowups.length ? nextFollowups : undefined,
        nowMs,
      });

      const stamp = new Date(nowMs).toISOString();
      db.prepare(
        `UPDATE scheduled_emails
         SET to_email=?, subject=?, preview_text=?, html=?, body=?, attachment_ids_json=?,
             funnel_id=?, followups_json=?, scheduled_for=?, recipient_tz_label=?, updated_at=?
         WHERE id=? AND project_id=? AND status='SCHEDULED'`,
      ).run(
        nextTo,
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
      );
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
           WHERE s.id=?`,
        )
        .get(id) as ScheduledRow;
      res.json(serializeScheduled(db, updated));
    });

    /** Cancel a SCHEDULED email, optionally restoring it back to the sender's draft. */
    app.post('/api/projects/:projectId/outbox/:id/cancel', (req, res) => {
      if (req.user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot cancel scheduled emails.');
      }
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const id = positiveId(req.params.id);
      const existing = db
        .prepare('SELECT * FROM scheduled_emails WHERE id=? AND project_id=?')
        .get(id, project.id) as ScheduledRow | undefined;
      if (!existing) throw new HttpError(404, 'Scheduled email not found.');
      if (req.user.role !== 'admin' && existing.account_id !== req.user.id) {
        throw new HttpError(403, 'You can only cancel your own scheduled emails.');
      }
      if (existing.status !== 'SCHEDULED') {
        throw new HttpError(409, 'Only scheduled emails waiting to send can be cancelled.');
      }
      const input = cancelSchema.parse(req.body ?? {});
      const stamp = new Date(clock()).toISOString();

      db.transaction(() => {
        const changed = db
          .prepare(
            "UPDATE scheduled_emails SET status='CANCELLED', updated_at=? WHERE id=? AND project_id=? AND status='SCHEDULED'",
          )
          .run(stamp, id, project.id).changes;
        if (!changed) {
          throw new HttpError(409, 'This email has already started sending.');
        }
        if (input.restore_draft) {
          const cur = savedDraft(db, project.id, existing.lead_id, existing.account_id);
          const restored: EmailDraftDocument = {
            to: existing.to_email,
            subject: existing.subject,
            preview_text: existing.preview_text,
            html: existing.html,
            attachment_ids: parseJsonArray<number>(existing.attachment_ids_json),
            funnel_id: existing.funnel_id,
            followups: parseJsonArray<string>(existing.followups_json),
            template_id: existing.template_id,
            template_revision: existing.template_revision,
          };
          db.prepare(
            `INSERT INTO email_drafts
              (project_id,lead_id,account_id,revision,document_json,updated_at,ai_unapproved,ai_approved_at)
             VALUES (?,?,?,?,?,?,0,?)
             ON CONFLICT(project_id,lead_id,account_id) DO UPDATE SET
               revision=excluded.revision,
               document_json=excluded.document_json,
               updated_at=excluded.updated_at`,
          ).run(
            project.id,
            existing.lead_id,
            existing.account_id,
            cur.revision + 1,
            JSON.stringify(restored),
            stamp,
            existing.ai_approved_at,
          );
        }
        audit(
          db,
          project.id,
          req.user.name,
          'email.schedule_cancelled',
          `Cancelled scheduled email #${id} for lead #${existing.lead_id}.`,
          req.user.id,
        );
      })();

      const updated = db
        .prepare(
          `SELECT s.*, l.name AS lead_name, l.country AS lead_country
           FROM scheduled_emails s
           LEFT JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
           WHERE s.id=?`,
        )
        .get(id) as ScheduledRow;
      res.json(serializeScheduled(db, updated));
    });
  }

  return { install, tick };
}
