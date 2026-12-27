import { deliveryApproval, sendGate, addressReason, approvalReason } from './send-gate';
import { humanVoice } from './human-voice';
import { messageSignature } from './signature';
import { projectForWork } from './lead-query';
import { workspaceFooter } from './workspace-profile-schema';
import { contactLimit } from '../shared/contact-rank';
import { nextContactSlot, nextWorkingSlot, recipientZone } from '../shared/send-later';
import { contactDeliverySlot } from './contact-mail';
import { suggestionFilter, type SuggestionFilter } from '../shared/assistant';
import { projectConfig } from './ai-task-config';
import { providerKit, screenDraftInput } from './email-projection';
import { addressedToTarget, outreachAddresses, targetContactId } from './outreach-address';
import { isMailableWebsiteEmail } from './website-emails';
import { approvedTemplate } from './template-access';
import type { Express, Response } from 'express';
import { redactResult } from './assistant/redact';
import { createCompanyImage } from './company-image';
import { notifyLead } from './workspace';
import { z } from 'zod';
import { type Generate } from './ai';
import { meteredGenerate } from './ai-cost';
import { audit, hash, now, type DB, type Secrets } from './database';
import { stageOpen } from './gate';
import { lockedStages, type Stage } from '../shared/stages';
import { advanceStage, currentStage } from './stages';
import { stageSql } from './stage-sql';
import { adminOnly } from './auth';
import { calendarDay, HttpError, positiveId, requiredText, text } from './validation';
import { getProjectMailSettings, renderEmail, type SmtpConfig } from './email';
import { leadEffectiveBrandId } from './brands';
import { getDefaultBrand } from './brand-schema';
import {
  enforceVoiceKitOnEmail,
  readBrandVoiceKit,
  verifiedFactsForProject,
  voiceKitSystemRule,
} from './brand-voice';
import {
  hasUsableCopyMailbox,
  pickMailbox,
  tryPickMailboxForPreview,
} from './mailbox-pick';
import { DailyCapReachedError } from './sending-policy';
import {
  applyMerge,
  blocksSchema,
  mergeContext,
  renderBlocks,
  unfilledPlaceholders,
  unfilledPlaceholdersInBlocks,
  validateBlocks,
} from './email-blocks';
import { renderHtmlEmail, unfilledPlaceholdersInNodes, type ImageLoader } from './email-html';
import {
  countImagesInNodes,
  firstEmailProblems,
  firstEmailRules,
  isFirstEmail,
} from './first-email-guards';
import { fileMeta, imageLoader, loadFiles } from './email-files';
import {
  DeliveryHold,
  assertOutreachAllowed,
  inboxHealthySql,
  assertCanContact,
  outreachEventLead,
  outreachFooterText,
  recipientKey,
  suppressRecipient,
  type createOutreach,
  type OutgoingFile,
} from './outreach';
import {
  blocksToHtml,
  emailText,
  fileIds,
  hasContent,
  maxEmailHtml,
  mergeFieldsIn,
  parseEmailHtml,
  sanitizeEmailHtml,
  serializeEmailHtml,
  textToHtml,
} from '../shared/email-html';
import {
  emptyCounts,
  funnelGenerateAngles,
  enrollmentPaused,
  stopsFollowUp,
  funnelGreetingStyles,
  funnelHasAbTest,
  isCallStep,
  isNonEmailStep,
  isStopStep,
  isTaskStep,
  stepHasVariantB,
  suggestCampaign,
  type Funnel,
  type FunnelCounts,
  type FunnelProgress,
  type FunnelStep,
  type FunnelVariant,
  type GeneratedFunnelDraft,
  type VariantStats,
} from '../shared/funnels';
import { scheduleNextSend } from '../shared/schedule';
import type { CampaignOption } from '../shared/email';
import type { LeadContact } from '../shared/research';
import type { Lead, Project, User } from '../shared/types';

const day = 86_400_000;
const hour = 3_600_000;

/** A person research found on the company's website, as a campaign addresses them. */
type ContactRecipient = Pick<LeadContact, 'id' | 'name' | 'role' | 'email' | 'phone'>;
function readContact(db: DB, projectId: number, leadId: number, contactId: number) {
  return db
    .prepare(
      'SELECT id,name,role,email,phone FROM lead_contacts WHERE id=? AND project_id=? AND lead_id=?',
    )
    .get(contactId, projectId, leadId) as ContactRecipient | undefined;
}
/**
 * The lead as one of its contacts receives it: that person's name, role and address fill every
 * merge field, so a message to them never carries the primary contact's details.
 */
function addressedTo(lead: Lead, contact: ContactRecipient): Lead {
  return {
    ...lead,
    contact_name: contact.name,
    contact_role: contact.role,
    contact_email: contact.email,
    contact_phone: contact.phone,
  };
}
/** A contact's address as stored on an enrollment, or '' when it is not a usable address. */
function contactKey(email: string) {
  try {
    return recipientKey(email);
  } catch {
    return '';
  }
}
/** Ends a sequence for good (STOPPED with a cause) instead of leaving it BLOCKED for review. */
class SequenceStop extends HttpError {
  constructor(
    public stopCause: string,
    message: string,
  ) {
    super(409, message);
  }
}
/** No email was sent, or tried, to the address on this enrollment. */
const unlogged = `NOT EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=funnel_enrollments.project_id
  AND m.lead_id=funnel_enrollments.lead_id AND lower(trim(m.to_email))=funnel_enrollments.recipient)`;
/**
 * Erasing a person stops whatever was still due to reach them, inside the caller's transaction.
 * Their enrollments stay as outreach history, but the address on one is removed unless the
 * email log already holds it for this lead (a message went, or was attempted, to it): erasure
 * never leaves more of them behind than that log keeps. `addresses` were cleared from the
 * company's own record, whose sequences name no contact.
 */
export function stopContactSequences(
  db: DB,
  projectId: number,
  leadId: number,
  contactIds: number[],
  addresses: string[] = [],
) {
  const theirs = `project_id=@projectId AND lead_id=@leadId AND (contact_id=@contactId OR (
    contact_id IS NULL AND recipient=@address AND NOT EXISTS (SELECT 1 FROM leads l
      WHERE l.project_id=@projectId AND l.id=@leadId
        AND @address IN (lower(trim(l.contact_email)),lower(trim(l.company_email))))))`;
  const stop = db.prepare(
    `UPDATE funnel_enrollments SET status='STOPPED',stop_cause='CONTACT_ERASED',reason=@reason,updated_at=@at
    WHERE ${theirs} AND status IN ('QUEUED','BLOCKED')`,
  );
  // A sequence mid-send keeps its address: its delivery is being logged under it right now,
  // and the check just before the message leaves finds the person gone and stops it.
  const redact = db.prepare(
    `UPDATE funnel_enrollments SET recipient='erased contact ' || id
    WHERE ${theirs} AND status<>'SENDING' AND ${unlogged}`,
  );
  for (const [contactId, address] of [
    ...contactIds.map((id) => [id, null] as const),
    ...addresses.filter((email) => email.trim()).map((email) => [null, email.trim().toLowerCase()] as const),
  ]) {
    const person = { projectId, leadId, contactId, address };
    stop.run({
      ...person,
      reason: 'The person was erased from this lead, so the rest of this sequence will not be sent.',
      at: now(),
    });
    redact.run(person);
  }
}

/** HH:mm on a 24-hour clock, or empty to send as soon as the delay elapses. */
const sendTimeSchema = text(5)
  .optional()
  .default('')
  .refine((s) => !s || /^([01]\d|2[0-3]):[0-5]\d$/.test(s), 'Use a send time like 09:00.');

export { scheduleNextSend };

/**
 * Reports a bad block the way the composer does. Left to the schema alone, a designed step
 * fails with a validator path like "steps.0.blocks.2.url", which means nothing to someone
 * editing a campaign message; the usual cause is leaving a Button on its placeholder link.
 */
function assertDesignedSteps(body: unknown) {
  if (!body || typeof body !== 'object') return;
  const steps = (body as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return;
  steps.forEach((step, index) => {
    const ch = step && typeof step === 'object' ? (step as { channel?: unknown }).channel : undefined;
    if (ch === 'call' || ch === 'task' || ch === 'stop') return;
    const blocks = step && typeof step === 'object' ? (step as { blocks?: unknown }).blocks : null;
    if (!Array.isArray(blocks) || !blocks.length) return;
    const { problems } = validateBlocks(blocks);
    if (problems.length)
      throw new HttpError(400, 'Message ' + (index + 1) + ' — ' + problems[0].message);
  });
}
const sequenceSchema = (limit: number) => z
  .object({
    name: requiredText(120),
    audience: text(500).default(''),
    /** A matched incoming reply stops the rest of the sequence. On unless someone turns it off. */
    stop_on_reply: z.boolean().default(true),
    /** Skip Saturday/Sunday and honor recipient country business hours when scheduling sends. */
    skip_weekends: z.boolean().default(true),
    /** "Count opens": each message with an HTML part carries a 1×1 image (server/funnel-opens.ts). */
    track_opens: z.boolean().default(true),
    /** Which fit scores this sequence is for; the composer pre-selects by it. */
    fit_band: z.enum(['ANY', 'HIGH', 'EMAIL']).default('ANY'),
    steps: z
      .array(
        z
          .object({
            channel: z.enum(['email', 'call', 'task', 'stop']).default('email'),
            condition: z.enum(['if_no_reply']).optional(),
            delay_days: z.number().int().min(0).max(90),
            send_time: sendTimeSchema,
            title: text(120).optional(),
            note: text(500).optional(),
            to: text(200)
              .refine((s) => !/[\r\n]/.test(s), 'Recipient cannot contain line breaks.')
              .optional(),
            subject: z
              .string()
              .max(200)
              .refine((s) => !/[\r\n]/.test(s), 'Subject cannot contain line breaks.')
              .transform((s) => s.trim())
              .optional(),
            body: text(10000).optional(),
            blocks: blocksSchema.optional(),
            html: z.string().max(maxEmailHtml).optional(),
            attach_company_image: z.boolean().optional(),
            attachment_ids: z.array(z.number().int().positive()).max(10).optional(),
            template_id: z.number().int().positive().optional(),
            template_revision: z.number().int().positive().optional(),
            subject_b: z
              .string()
              .max(200)
              .refine((s) => !/[\r\n]/.test(s), 'Subject B cannot contain line breaks.')
              .transform((s) => s.trim())
              .optional(),
            body_b: text(10000).optional(),
            html_b: z.string().max(maxEmailHtml).optional(),
          })
          .strict()
          .superRefine((step, ctx) => {
            if (step.channel === 'call' || step.channel === 'task' || step.channel === 'stop') {
              if (
                step.subject !== undefined ||
                step.body !== undefined ||
                step.html !== undefined ||
                step.blocks !== undefined ||
                step.to !== undefined ||
                step.attach_company_image ||
                step.attachment_ids !== undefined ||
                step.template_id !== undefined ||
                step.template_revision !== undefined ||
                step.subject_b !== undefined ||
                step.body_b !== undefined ||
                step.html_b !== undefined
              ) {
                const kindLabel =
                  step.channel === 'call'
                    ? 'call'
                    : step.channel === 'task'
                      ? 'task'
                      : 'stop';
                ctx.addIssue({ code: 'custom', message: `A ${kindLabel} step has no message.` });
              }
              if ((step.channel === 'call' || step.channel === 'task') && (step.title || '').trim().length < 3) {
                ctx.addIssue({
                  code: 'custom',
                  path: ['title'],
                  message:
                    step.channel === 'call'
                      ? 'Write a short title for the call task (at least 3 characters).'
                      : 'Write a short title for the task (at least 3 characters).',
                });
              }
              return;
            }
            if (!step.subject || !step.subject.trim()) {
              ctx.addIssue({
                code: 'custom',
                path: ['subject'],
                message: 'Write a subject for each email.',
              });
            }
            const hasMessage =
              Boolean(step.blocks?.length) ||
              Boolean(step.html && hasContent(step.html)) ||
              (step.body || '').trim().length >= 20;
            if (!hasMessage) {
              ctx.addIssue({
                code: 'custom',
                message: 'Write the message, or design it with blocks.',
              });
            }
          }),
      )
      .min(1)
      .max(limit),
  })
  .strict()
  .refine((f) => (f.steps[0]?.channel ?? 'email') === 'email', 'The first step must be an email.')
  .refine(
    (f) => f.steps.slice(0, -1).every((s) => s.channel !== 'stop'),
    'A stop step must be the last step in the sequence.',
  )
  .refine(
    (f) => f.steps.slice(1).every((s) => s.delay_days >= 1),
    'Follow-ups must be at least one day apart.',
  );
export const funnelSchema = sequenceSchema(4);
// Longer outlines must be shortened in the editor before activation.
const extendedDraftSchema = sequenceSchema(8);
type StoredFunnel = Omit<Funnel, 'steps' | 'stop_on_reply' | 'skip_weekends' | 'track_opens'> & {
  steps_json: string;
  stop_on_reply: number;
  skip_weekends: number;
  track_opens: number;
};
interface Job {
  delivery_approval: string | null;
  id: number;
  project_id: number;
  funnel_id: number;
  lead_id: number;
  /** A researched contact of the lead, or null for the lead's primary contact. */
  contact_id: number | null;
  recipient: string;
  lead_revision: number;
  training_version: number;
  account_id: number;
  created_by: string;
  status: string;
  next_step: number;
  next_send_at: number;
  schedule_json: string;
  mailbox_id: number | null;
  variant?: FunnelVariant;
}
const selectFunnel = `SELECT f.*,
  (SELECT COUNT(*) FROM funnel_enrollments e WHERE e.funnel_id=f.id AND e.project_id=f.project_id) enrolled_count,
  (SELECT COUNT(*) FROM funnel_enrollments e WHERE e.funnel_id=f.id AND e.project_id=f.project_id AND e.status IN ('QUEUED','SENDING')) queued_count,
  (SELECT COUNT(*) FROM funnel_enrollments e WHERE e.funnel_id=f.id AND e.project_id=f.project_id AND e.status='CONVERTED') converted_count
  FROM funnels f`;
const serialize = ({
  steps_json,
  stop_on_reply,
  skip_weekends,
  track_opens,
  ...row
}: StoredFunnel): Funnel => ({
  ...row,
  stop_on_reply: Boolean(stop_on_reply),
  skip_weekends: Boolean(skip_weekends),
  track_opens: Boolean(track_opens),
  steps: JSON.parse(steps_json),
});
/** The body a step shows in the rich-text editor, whichever way it was written. */
export function stepHtml(step: FunnelStep) {
  if (isNonEmailStep(step)) return '';
  if (step.html) return step.html;
  if (step.blocks?.length) return blocksToHtml(step.blocks);
  return textToHtml(step.body || '');
}
/** Follow-up times chosen when a campaign started from a hand-sent first message. */
function parseSchedule(value: string): Array<number | null> {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((v) => (typeof v === 'number' ? v : null)) : [];
  } catch {
    return [];
  }
}

const generateFunnelInputSchema = z
  .object({
    service_focus: text(160).default(''),
    audience: text(300).default(''),
    angle: z.enum(funnelGenerateAngles).default('general'),
    step_count: z.number().int().min(1).max(4).default(3),
    include_ab_test: z.boolean().default(true),
    greeting_style: z.enum(funnelGreetingStyles).default('named'),
    fit_band: z.enum(['ANY', 'HIGH', 'EMAIL']).default('ANY'),
    brand_id: z.number().int().positive().optional(),
  })
  .strict();

const generatedStepSchema = z.object({
  delay_days: z.number().int().min(0).max(90).optional(),
  send_time: z.string().max(10).optional(),
  subject: requiredText(200),
  html: z.string().min(1).max(maxEmailHtml),
  subject_b: z.string().max(200).optional(),
  html_b: z.string().max(maxEmailHtml).optional(),
});

const generatedFunnelResponseSchema = z.object({
  name: requiredText(120),
  audience: text(500).default(''),
  notes: text(600).default(''),
  steps: z.array(generatedStepSchema).min(1).max(4),
});

const generateFunnelPrompt = [
  'You design concise, credible B2B outreach email funnels grounded strictly in the supplied project context, approved services, and outreach goal.',
  'Return strict JSON: {"name": string, "audience": string, "notes": string, "steps": [{"delay_days": integer, "send_time": "HH:mm", "subject": string, "html": string, "subject_b"?: string, "html_b"?: string}]}.',
  'Rules:',
  '- Return the exact number of steps requested in step_count (step 1 has delay_days 0; follow-ups have delay_days >= 1, e.g. 3 and 7).',
  '- Step 1 must be under 80 words, plain, no link, direct, peer-to-peer, and end with a low-friction question. For step 1 use only p and br tags, no links, no images, and no {{booking_link}} or {{website}} URLs.',
  '- Follow-up steps must be shorter (< 90 words), add a distinct angle, and close cleanly on the final touch.',
  '- Only use merge fields from the supplied allowed_merge_fields list (written like {{company}}). Never invent new merge fields or use any token absent from allowed_merge_fields.',
  '- Write {{booking_link}} and {{website}} as plain text inside <p> tags on follow-up steps only (never on step 1, and never inside an <a href="..."> attribute).',
  '- If greeting_style is "team", greet the company team (e.g. "Hello {{company}} team,") and never use {{contact_first_name}} or {{contact_name}}.',
  '- If include_ab_test is true, provide a meaningfully different subject_b and html_b on step 1 (e.g. curiosity question vs concrete observation).',
  '- Use only p and br tags on step 1; on follow-up steps you may use: p, br, strong, em, u, ul, ol, li, a, h2, h3, blockquote.',
  '- Never invent metrics, case studies, prices, guarantees, or claims not supported by the supplied project context.',
  humanVoice,
  voiceKitSystemRule,
  '- Do not add an unsubscribe footer; the mailer adds that automatically. You may end with a short sign-off using {{sender_name}}.',
  '- "notes" is one or two sentences explaining the sequence strategy and A/B test angle.',
].join(' ');

/** Records an outreach outcome, updates outreach_status, stops active sequences, audits and notifies. */
export function recordOutcome(
  db: DB,
  project: Project,
  leadId: number,
  outcome: string,
  notes: string,
  actor: string,
) {
  db.transaction(() => {
    const lead = outreachEventLead(db, project.id, leadId);
    db.prepare(
      'INSERT INTO outreach_events (project_id,lead_id,outcome,notes,created_by,created_at) VALUES (?,?,?,?,?,?)',
    ).run(project.id, leadId, outcome, notes, actor, now());
    db.prepare(
      "UPDATE leads SET outreach_status=CASE WHEN outreach_status='UNSUBSCRIBED' THEN outreach_status ELSE ? END WHERE id=? AND project_id=?",
    ).run(outcome, leadId, project.id);
    if (outcome === 'REPLIED' || outcome === 'INTERESTED') {
      advanceStage(db, { projectId: project.id, leadId, to: 'REPLIED' });
    }
    db.prepare(
      `UPDATE funnel_enrollments SET status=?,reason=?,updated_at=?
      WHERE project_id=? AND lead_id=? AND status!='UNSUBSCRIBED'`,
    ).run(outcome, notes, now(), project.id, leadId);
    // Stop the recipient's other queued funnels too; do not disclose other project data.
    if (lead.contact_email) {
      const recipient = recipientKey(lead.contact_email);
      if (outcome === 'UNSUBSCRIBED')
        suppressRecipient(db, recipient, 'Unsubscribe recorded by the team.');
      else
        db.prepare(
          `UPDATE funnel_enrollments SET status='STOPPED',reason='Recipient response recorded.',updated_at=?
        WHERE recipient=? AND status IN ('QUEUED','SENDING')`,
        ).run(now(), recipient);
    }
    audit(
      db,
      project.id,
      actor,
      'lead.outreach_' + outcome.toLowerCase(),
      'Lead #' + leadId + ': ' + notes,
    );
    notifyLead(
      db,
      project.id,
      leadId,
      'outcome',
      'A response was recorded: ' + outcome.replaceAll('_', ' ').toLowerCase(),
    );
  })();
}

// Shared by the sequence screen and dated reports. Each predicate contributes
// at most one count per enrollment, even with several messages or replies.
export function enrollmentFlags(dated = false) {
  const during = (column: string) => (dated ? ` AND ${column}>=@lo AND ${column}<@hi` : '');
  return {
    sent: `(e.schedule_json<>''${during('e.created_at')}) OR EXISTS (
      SELECT 1 FROM email_deliveries d WHERE d.status='SENT'
        AND d.project_id=e.project_id AND d.lead_id=e.lead_id
        AND d.delivery_key LIKE 'funnel:'||e.id||':%'
        ${dated ? 'AND d.started_at>=@loMs AND d.started_at<@hiMs' : ''})`,
    replied: `(e.status IN ('REPLIED','INTERESTED','CONVERTED')${during('e.updated_at')})
      OR EXISTS (SELECT 1 FROM incoming_messages i
        WHERE i.project_id=e.project_id AND i.lead_id=e.lead_id
          AND lower(trim(i.from_email))=e.recipient AND i.received_at>=e.created_at
          AND i.reply_category<>'OUT_OF_OFFICE'${during('i.received_at')})`,
    bounced: `(e.stop_cause='BOUNCED'${during('e.updated_at')})
      OR EXISTS (SELECT 1 FROM email_bounces b
        WHERE b.recipient=e.recipient AND b.project_id=e.project_id AND b.lead_id=e.lead_id
          AND b.created_at>=e.created_at${during('b.created_at')})`,
  };
}

function funnelScope(
  projectId: number,
  focus: SuggestionFilter<'funnels'> | undefined,
  now: number,
) {
  const params = [projectId];
  let sql = ' WHERE f.project_id=?';
  if (focus === 'draft_sequences') sql += " AND f.status='DRAFT'";
  if (focus === 'paused' || focus === 'bounced') {
    const paused =
      "e.status='QUEUED' AND e.paused_at IS NOT NULL AND (e.paused_until IS NULL OR e.paused_until>?)";
    if (focus === 'paused') params.push(now);
    sql += ` AND EXISTS (SELECT 1 FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id
      WHERE e.project_id=f.project_id AND e.funnel_id=f.id AND l.archived_at IS NULL AND (${focus === 'paused' ? paused : enrollmentFlags().bounced}))`;
  }
  return { sql, params };
}

export function countFocusedFunnels(
  db: DB,
  projectId: number,
  focus: SuggestionFilter<'funnels'>,
  now: number,
) {
  const { sql, params } = funnelScope(projectId, focus, now);
  return db
    .prepare('SELECT count(*) FROM funnels f' + sql)
    .pluck()
    .get(...params) as number;
}

export function listProjectFunnels(
  db: DB,
  projectId: number,
  user: User,
  now: number,
  focus?: unknown,
) {
  if (user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
  const scope = funnelScope(projectId, suggestionFilter('funnels', focus), now);
  return db
    .prepare(selectFunnel + scope.sql + ' ORDER BY f.id DESC')
    .all(...scope.params) as StoredFunnel[];
}

export function serializeEnrollment(row: unknown) {
  const { lead_stage, delivery_approval, ...enrollment } = row as Record<string, unknown> & { lead_stage: Stage };
  const contact_locked = !lead_stage || !stageOpen(lead_stage);
  return { ...enrollment, recipient: contact_locked ? '' : enrollment.recipient, contact_locked };
}

export function createFunnels(options: {
  db: DB;
  secrets: Secrets;
  publicOrigin: string;
  outreach: ReturnType<typeof createOutreach>;
  getProject: (db: DB, id: number, user?: User) => Project;
  generate?: Generate;
  clock?: () => number;
}) {
  const { db, secrets, publicOrigin, outreach, getProject, generate } = options;
  const clock = options.clock ?? Date.now;
  const getFunnel = (projectId: number, id: number) => {
    const row = db.prepare(selectFunnel + ' WHERE f.project_id=? AND f.id=?').get(projectId, id) as
      StoredFunnel | undefined;
    if (!row) throw new HttpError(404, 'Sequence not found in this project.');
    return serialize(row);
  };
  /** Where each funnel's leads are: waiting for which message, or how their sequence ended. */
  function progress(projectId: number) {
    const rows = db
      .prepare(
        `SELECT funnel_id,status,next_step,stop_cause,COUNT(*) n FROM funnel_enrollments
        WHERE project_id=? GROUP BY funnel_id,status,next_step,stop_cause`,
      )
      .all(projectId) as Array<{
      funnel_id: number;
      status: string;
      next_step: number;
      stop_cause: string;
      n: number;
    }>;
    const byFunnel = new Map<number, FunnelProgress>();
    for (const row of rows) {
      const entry = byFunnel.get(row.funnel_id) || {
        waiting: [0, 0, 0, 0] as [number, number, number, number],
        replied: 0,
        bounced: 0,
        stopped: 0,
        blocked: 0,
        completed: 0,
        total: 0,
      };
      entry.total += row.n;
      if (row.status === 'QUEUED' || row.status === 'SENDING')
        entry.waiting[Math.min(3, Math.max(0, row.next_step))] += row.n;
      else if (row.stop_cause === 'BOUNCED') entry.bounced += row.n;
      else if (['REPLIED', 'INTERESTED', 'CONVERTED'].includes(row.status)) entry.replied += row.n;
      else if (row.status === 'COMPLETED') entry.completed += row.n;
      else if (row.status === 'BLOCKED') entry.blocked += row.n;
      else entry.stopped += row.n;
      byFunnel.set(row.funnel_id, entry);
    }
    return byFunnel;
  }
  /**
   * How many of each funnel's sequences reached each stage, decided once per enrollment:
   *
   * - Sent: the delivery ledger holds an accepted message under one of the sequence's own
   *   delivery keys ('funnel:<enrollment>:<step>', up to four steps), or the sequence
   *   was started from the composer (schedule_json is set only by startCampaign, which runs once
   *   its hand-sent first message was accepted). An uncertain delivery does not count.
   * - Follow-up: any email step after step 0 was accepted.
   * - Opened: a message of the sequence had its image loaded at least once.
   * - Replied: the status says a reply, interest or conversion was recorded (what the progress
   *   strip counts), or a reply from the sequence's own recipient was matched to the lead after
   *   it joined, which is the only trace a reply leaves on a funnel that keeps going.
   * - Bounced: a bounce stopped the sequence, or its address bounced for this lead after it
   *   joined (a delivery report can arrive after the last message, when nothing is left to stop).
   *
   * The rates divide by the sequences sent and only count stages those sequences reached, so a
   * response recorded before anything went out cannot push a rate past 100%.
   */
  function counts(projectId: number) {
    const flags = enrollmentFlags();
    const rows = db
      .prepare(
        `SELECT e.funnel_id, e.variant,
          (${flags.sent}) sent,
          (${flags.replied}) replied,
          (${flags.bounced}) bounced,
          EXISTS (SELECT 1 FROM email_deliveries d WHERE d.status='SENT'
            AND d.delivery_key LIKE 'funnel:'||e.id||':%'
            AND d.delivery_key<>'funnel:'||e.id||':0') followed_up,
          EXISTS (SELECT 1 FROM funnel_message_opens o
            WHERE o.project_id=e.project_id AND o.enrollment_id=e.id AND o.open_count>0) opened
        FROM funnel_enrollments e WHERE e.project_id=?`,
      )
      .all(projectId) as Array<{
      funnel_id: number;
      variant: string;
      sent: number;
      followed_up: number;
      opened: number;
      replied: number;
      bounced: number;
    }>;
    interface VariantTally {
      enrolled: number;
      sent: number;
      opened: number;
      replied: number;
      sent_opened: number;
      sent_replied: number;
    }
    const emptyVariant = (): VariantTally => ({
      enrolled: 0,
      sent: 0,
      opened: 0,
      replied: 0,
      sent_opened: 0,
      sent_replied: 0,
    });
    const toVariantStats = (v: VariantTally): VariantStats => ({
      enrolled: v.enrolled,
      sent: v.sent,
      opened: v.opened,
      replied: v.replied,
      open_rate: v.sent ? v.sent_opened / v.sent : null,
      reply_rate: v.sent ? v.sent_replied / v.sent : null,
    });
    const tallies = new Map<
      number,
      FunnelCounts & {
        sent_opened: number;
        sent_replied: number;
        byVariant: { A: VariantTally; B: VariantTally };
      }
    >();
    for (const row of rows) {
      const tally = tallies.get(row.funnel_id) || {
        ...emptyCounts,
        sent_opened: 0,
        sent_replied: 0,
        byVariant: { A: emptyVariant(), B: emptyVariant() },
      };
      tally.enrolled++;
      tally.sent += row.sent;
      tally.followed_up += row.followed_up;
      tally.opened += row.opened;
      tally.replied += row.replied;
      tally.bounced += row.bounced;
      tally.sent_opened += row.sent && row.opened;
      tally.sent_replied += row.sent && row.replied;
      const vt = row.variant === 'B' ? tally.byVariant.B : tally.byVariant.A;
      vt.enrolled++;
      vt.sent += row.sent;
      vt.opened += row.opened;
      vt.replied += row.replied;
      vt.sent_opened += row.sent && row.opened;
      vt.sent_replied += row.sent && row.replied;
      tallies.set(row.funnel_id, tally);
    }
    const byFunnel = new Map<number, FunnelCounts>();
    for (const [funnelId, { sent_opened, sent_replied, byVariant, ...tally }] of tallies)
      byFunnel.set(funnelId, {
        ...tally,
        open_rate: tally.sent ? sent_opened / tally.sent : null,
        reply_rate: tally.sent ? sent_replied / tally.sent : null,
        ...(byVariant.B.enrolled > 0
          ? { variants: { A: toVariantStats(byVariant.A), B: toVariantStats(byVariant.B) } }
          : {}),
      });
    return byFunnel;
  }
  /** Moves "Recently updated": an edit, a start or pause, the open switch, new enrollments. */
  function touch(projectId: number, funnelId: number) {
    db.prepare('UPDATE funnels SET updated_at=? WHERE id=? AND project_id=?').run(
      now(),
      funnelId,
      projectId,
    );
  }
  function eligible(
    project: Project,
    leadId: number,
    /**
     * allowBounced is for a researched contact: the lead's BOUNCED says its primary address
     * failed, which says nothing about another person's. Their own address is still checked
     * against suppression, bounces included.
     */
    rules: { allowReplied?: boolean; allowBounced?: boolean } = {},
  ): Lead {
    const lead = db
      .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as
      (Lead & { outreach_status: string; archived_at: string | null }) | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');
    if (lead.archived_at)
      throw new HttpError(409, 'This company is archived. Restore it before emailing it.');
    assertOutreachAllowed(db, project.id, lead.id);
    if (
      lead.status !== 'QUALIFIED' ||
      !lead.latest_run_id ||
      !project.active_version ||
      project.revision !== project.trained_revision ||
      lead.training_version !== project.active_version ||
      lead.qualified_revision !== lead.revision
    )
      throw new HttpError(
        409,
        'This company needs a current, qualified result before enrollment or sending.',
      );
    if (lead.outreach_status === 'BOUNCED' && !rules.allowBounced)
      throw new HttpError(409, 'Email to this company bounced. Update the contact first.');
    if (stopsFollowUp(lead.outreach_status, rules.allowReplied))
      throw new HttpError(409, 'This company has a response or stop recorded.');
    return lead;
  }
  /**
   * The company's own address, or one its website publishes, as a sequence recipient, greeted as its
   * team. Null when `to` is the main contact's address or neither.
   */
  function companyRecipient(projectId: number, leadId: number, to: string): Lead | null {
    const lead = db
      .prepare('SELECT * FROM leads WHERE project_id=? AND id=?')
      .get(projectId, leadId) as Lead | undefined;
    const address = to.trim().toLowerCase();
    if (
      !lead ||
      !address ||
      address === lead.contact_email?.trim().toLowerCase()
    )
      return null;
    const company = lead.company_email?.trim() ?? '';
    if (address !== company.toLowerCase() && !isMailableWebsiteEmail(db, lead, address)) return null;
    return addressedToTarget(lead, {
      email: address === company.toLowerCase() ? company : address,
      name: '',
      role: '',
    });
  }
  /** The lead as `to` receives it, held to the same rules. Without the company's address: the main contact. */
  function primaryLead(project: Project, leadId: number, to = ''): Lead {
    const company = companyRecipient(project.id, leadId, to);
    // BOUNCED is about the main contact's address, not the company's.
    const lead = eligible(project, leadId, { allowBounced: !!company });
    return company
      ? addressedToTarget(lead, { email: company.contact_email, name: '', role: '' })
      : lead;
  }
  /** Checks that every file a step names still belongs to the project and fits one message. */
  function assertStepFiles(projectId: number, steps: FunnelStep[]) {
    steps.forEach((step, index) => {
      if (isNonEmailStep(step)) return;
      if (step.attach_company_image && (!index || step.body_b || step.html_b ||
          !step.html || step.html.split('{{company_image}}').length!==2 ||
          !/>\s*{{company_image}}\s*</.test(step.html))) {
        throw new HttpError(400,'Place {{company_image}} on a separate line in a follow-up email with one body.');
      }
      const inline = step.html ? fileIds(parseEmailHtml(step.html, { projectId }), projectId) : [];
      const inlineB = step.html_b
        ? fileIds(parseEmailHtml(step.html_b, { projectId }), projectId)
        : [];
      const ids = [...new Set([...(step.attachment_ids || []), ...inline, ...inlineB])];
      const found = fileMeta(db, projectId, ids);
      if (found.length !== ids.length)
        throw new HttpError(
          400,
          'Message ' +
            (index + 1) +
            ' — a file is no longer available. Remove it and add it again.',
        );
      const size = found.reduce((sum, file) => sum + file.size, 0);
      if (size > 20 * 1024 * 1024)
        throw new HttpError(413, 'Message ' + (index + 1) + ' — files add up to more than 20 MB.');
    });
  }
  /** The stored form: rich text re-sanitized here, and nothing added a step did not have. */
  function storedSteps(projectId: number, steps: z.infer<typeof funnelSchema>['steps']) {
    const stored = steps.map((step): FunnelStep => {
      if (step.channel === 'call' || step.channel === 'task') {
        return {
          delay_days: step.delay_days,
          send_time: step.send_time,
          channel: step.channel,
          ...(step.condition ? { condition: step.condition } : {}),
          title: (step.title || '').trim(),
          note: (step.note || '').trim(),
        };
      }
      if (step.channel === 'stop') {
        return {
          delay_days: step.delay_days,
          send_time: step.send_time,
          channel: 'stop',
          ...(step.condition ? { condition: step.condition } : {}),
          note: (step.note || '').trim(),
        };
      }
      const { html, attachment_ids, blocks, subject_b, body_b, html_b, title: _t, note: _n, channel: _c, condition, template_id, template_revision, ...rest } = step;
      const cleanHtmlB = html_b !== undefined ? sanitizeEmailHtml(html_b, { projectId }) : undefined;
      return {
        ...rest,
        ...(condition ? { condition } : {}),
        ...(template_id ? { template_id } : {}),
        ...(template_revision ? { template_revision } : {}),
        to: rest.to ?? '{{contact_email}}',
        subject: rest.subject || '',
        body: rest.body ?? '',
        ...(blocks ? { blocks } : {}),
        ...(html !== undefined ? { html: sanitizeEmailHtml(html, { projectId }) } : {}),
        ...(attachment_ids?.length ? { attachment_ids: [...new Set(attachment_ids)] } : {}),
        ...(subject_b ? { subject_b } : {}),
        ...(body_b ? { body_b } : {}),
        ...(cleanHtmlB && hasContent(cleanHtmlB) ? { html_b: cleanHtmlB } : {}),
      } as FunnelStep;
    });
    assertStepFiles(projectId, stored);
    assertNoStepPlaceholders(projectId, stored);
    assertFirstStepGuards(projectId, stored);
    return stored;
  }
  /** Checks step 1 (when it is an email, plus Variant B if set) as a first-email template. */
  function assertFirstStepGuards(projectId: number, steps: FunnelStep[]) {
    const first = steps[0];
    if (!first || isNonEmailStep(first)) return;
    const checkVariant = (step: FunnelStep) => {
      const designed = Boolean(step.blocks?.length && !step.html);
      const html = step.html ?? null;
      const nodes = html ? parseEmailHtml(html, { projectId }) : [];
      const text = html
        ? emailText(nodes)
        : step.blocks?.length
          ? step.blocks
              .map((b) =>
                b.type === 'heading' || b.type === 'text' || b.type === 'quote'
                  ? b.text
                  : b.type === 'button'
                    ? b.label + ': ' + b.url
                    : '',
              )
              .filter(Boolean)
              .join('\n\n')
          : step.body || '';
      const err = firstEmailProblems(
        {
          subject: step.subject || '',
          text,
          html,
          attachments: step.attachment_ids?.length || 0,
          inline_images: countImagesInNodes(nodes),
          designed,
        },
        { allowMergeTags: true, rules: firstEmailRules(db, projectId) },
      ).find((problem) => problem.severity === 'error');
      if (err) throw new HttpError(400, 'Message 1 — ' + err.message);
    };
    checkVariant(first);
    if (stepHasVariantB(first)) checkVariant(stepForVariant(first, 'B'));
  }
  /** Refuses unfilled placeholder shapes in step templates before merge; {{field}} is allowed. */
  function assertNoStepPlaceholders(projectId: number, steps: FunnelStep[]) {
    steps.forEach((step, index) => {
      if (isNonEmailStep(step)) return;
      const found = new Set<string>();
      const add = (items: string[]) => items.forEach((item) => found.add(item));
      if (step.to) add(unfilledPlaceholders(step.to));
      add(unfilledPlaceholders(step.subject || ''));
      if (step.html) add(unfilledPlaceholdersInNodes(parseEmailHtml(step.html, { projectId })));
      else if (step.blocks?.length) add(unfilledPlaceholdersInBlocks(step.blocks));
      else add(unfilledPlaceholders(step.body || ''));
      if (step.subject_b) add(unfilledPlaceholders(step.subject_b));
      if (step.html_b) add(unfilledPlaceholdersInNodes(parseEmailHtml(step.html_b, { projectId })));
      else if (step.body_b) add(unfilledPlaceholders(step.body_b));
      if (found.size)
        throw new HttpError(
          400,
          'Message ' +
            (index + 1) +
            ' — Replace the placeholder before sending: ' +
            [...found].join(', '),
        );
    });
  }
  /** Resolves a step for Variant A or Variant B, falling back cleanly to Variant A where B is unset. */
  function stepForVariant(step: FunnelStep, variant: FunnelVariant): FunnelStep {
    if (variant !== 'B' || !stepHasVariantB(step)) return step;
    const subject = step.subject_b?.trim() ? step.subject_b : step.subject;
    if (step.html_b && hasContent(step.html_b)) {
      return {
        ...step,
        subject,
        html: step.html_b,
        blocks: undefined,
        body: step.body_b?.trim() ? step.body_b : step.body,
      };
    }
    if (step.body_b && step.body_b.trim()) {
      return {
        ...step,
        subject,
        body: step.body_b,
        html: undefined,
        blocks: undefined,
      };
    }
    return { ...step, subject };
  }
  /** Deterministic 50/50 split when any step defines Variant B; always 'A' otherwise. */
  function nextVariant(projectId: number, funnel: Funnel): FunnelVariant {
    if (!funnelHasAbTest(funnel.steps)) return 'A';
    const existing = (
      db
        .prepare('SELECT COUNT(*) n FROM funnel_enrollments WHERE project_id=? AND funnel_id=?')
        .get(projectId, funnel.id) as { n: number }
    ).n;
    return existing % 2 === 0 ? 'A' : 'B';
  }
  /**
   * Builds one message for one lead. 'send' attaches files and inline images; 'preview' embeds
   * images for the preview frame; 'check' only proves every merge field resolves.
   */
  function compose(
    step: FunnelStep,
    lead: Lead,
    config: SmtpConfig,
    sender: string,
    mode: 'send' | 'preview' | 'check' = 'send',
  ) {
    const context = mergeContext(db, lead, sender);
    const subject = applyMerge(step.subject || '', context);
    const to = step.to ? applyMerge(step.to, context) : null;
    const refuse = (missing: string[]) => {
      if (missing.length)
        throw new HttpError(
          409,
          'Fill missing merge fields: ' + missing.join(', '),
        );
    };
    if (to?.missing.length) {
      refuse(to.missing);
    }
    const attachments = (inline: number[]): OutgoingFile[] =>
      mode === 'send'
        ? loadFiles(db, lead.project_id, step.attachment_ids || [], inline).attachments.map(
            (file) => ({
              fileId: file.id,
              filename: file.filename,
              content: file.data,
              contentType: file.content_type,
            }),
          )
        : [];
    if (step.html) {
      const noImages: ImageLoader = () => new Map();
      const source=step.attach_company_image && mode!=='send'
        ? step.html.replace('{{company_image}}','Company image') : step.html;
      const rendered = renderHtmlEmail(source, {
        projectId: lead.project_id,
        context,
        fromName: sender,
        fromEmail: config.from_email,
        ...messageSignature(db, lead.project_id, lead.id, config),
        previewText: '',
        includeFooter: false,
        images: mode === 'send' ? 'cid' : 'data',
        loadImages: mode === 'check' ? noImages : imageLoader(db, lead.project_id),
      });
      refuse([
        ...new Set([...(to?.missing || []), ...subject.missing, ...rendered.missingMergeFields]),
      ]);
      if (mode !== 'preview') {
        const placeholders = [
          ...new Set([
            ...unfilledPlaceholders(subject.merged, { allowMergeTags: false }),
            ...unfilledPlaceholdersInNodes(rendered.nodes, { allowMergeTags: false }),
          ]),
        ];
        if (placeholders.length)
          throw new HttpError(
            400,
            'Replace the placeholder before sending: ' + placeholders.join(', '),
          );
      }
      return {
        to: to?.merged,
        subject: subject.merged,
        body: rendered.text,
        html: rendered.html,
        bodyHtml: serializeEmailHtml(rendered.nodes),
        inlineCount: Math.max(rendered.inline.length, countImagesInNodes(rendered.nodes)),
        attachmentCount: (step.attachment_ids || []).length,
        designed: false,
        files: [...rendered.inline, ...attachments(rendered.inline.map((file) => file.fileId))],
      };
    }
    if (step.blocks?.length) {
      // Rendered by the same server-side renderer the composer previews, so a designed
      // funnel message is delivered as the editor showed it, Outlook-safe tables and all.
      const rendered = renderBlocks(step.blocks, {
        context,
        fromName: sender,
        fromEmail: config.from_email,
        ...messageSignature(db, lead.project_id, lead.id, config),
        previewText: '',
        includeFooter: false,
      });
      refuse([
        ...new Set([...(to?.missing || []), ...subject.missing, ...rendered.missingMergeFields]),
      ]);
      if (mode !== 'preview') {
        const placeholders = [
          ...new Set([
            ...unfilledPlaceholders(subject.merged, { allowMergeTags: false }),
            ...rendered.placeholders,
          ]),
        ];
        if (placeholders.length)
          throw new HttpError(
            400,
            'Replace the placeholder before sending: ' + placeholders.join(', '),
          );
      }
      return {
        to: to?.merged,
        subject: subject.merged,
        body: rendered.text,
        html: rendered.html,
        bodyHtml: null as string | null,
        inlineCount: 0,
        attachmentCount: (step.attachment_ids || []).length,
        designed: true,
        files: attachments([]),
      };
    }
    const body = applyMerge(step.body || '', context);
    refuse([...new Set([...(to?.missing || []), ...subject.missing, ...body.missing])]);
    if (mode !== 'preview') {
      const placeholders = [
        ...new Set([
          ...unfilledPlaceholders(subject.merged, { allowMergeTags: false }),
          ...unfilledPlaceholders(body.merged, { allowMergeTags: false }),
        ]),
      ];
      if (placeholders.length)
        throw new HttpError(
          400,
          'Replace the placeholder before sending: ' + placeholders.join(', '),
        );
    }
    return {
      to: to?.merged,
      subject: subject.merged,
      body: body.merged,
      html: '',
      bodyHtml: null as string | null,
      inlineCount: 0,
      attachmentCount: (step.attachment_ids || []).length,
      designed: false,
      files: attachments([]),
    };
  }
  /** Every step may name its own recipient; fall back to the lead contact when unset. */
  function stepRecipient(built: { to?: string }, fallback: string) {
    return recipientKey((built.to || '').trim() || fallback);
  }
  function assertContactStep(index: number, sendTo: string, recipient: string) {
    if (sendTo !== recipient)
      throw new HttpError(
        409,
        'Message ' +
          (index + 1) +
          ' of this sequence is addressed to someone else, so it cannot be used for one person at a company.',
      );
  }
  /**
   * One of the lead's researched contacts as a campaign recipient. The lead is held to every
   * rule the primary contact is (current qualification, not archived, no response or stop
   * recorded); the address that is checked and mailed is the contact's own.
   */
  function contactTarget(project: Project, leadId: number, contactId: number) {
    const contact = readContact(db, project.id, leadId, contactId);
    if (!contact) throw new HttpError(404, 'Contact not found on this lead.');
    const lead = eligible(project, leadId, { allowBounced: true });
    if (!contact.email)
      throw new HttpError(
        409,
        'This contact has no published email address, so they cannot be emailed.',
      );
    return {
      lead,
      contact,
      person: addressedTo(lead, contact),
      recipient: recipientKey(contact.email),
    };
  }
  // Pending composer sends reserve a place until delivery, cancellation or refusal.
  function assertRoom(
    projectId: number,
    funnelId: number,
    leadId: number,
    recipient: string,
    scheduledId = 0,
  ) {
    const count = db
      .prepare(
        `SELECT
      (SELECT count(*) FROM funnel_enrollments WHERE project_id=? AND funnel_id=? AND lead_id=?) +
      (SELECT count(*) FROM scheduled_emails WHERE project_id=? AND funnel_id=? AND lead_id=?
        AND id<>? AND status IN ('SCHEDULED','SENDING'))`,
      )
      .pluck()
      .get(projectId, funnelId, leadId, projectId, funnelId, leadId, scheduledId) as number;
    if (count >= 3) throw new HttpError(409, contactLimit);
    if (
      db
        .prepare(
          `SELECT 1 FROM scheduled_emails WHERE project_id=? AND lead_id=? AND funnel_id=?
        AND id<>? AND lower(trim(to_email))=? AND status IN ('SCHEDULED','SENDING')`,
        )
        .get(projectId, leadId, funnelId, scheduledId, recipient)
    )
      throw new HttpError(409, 'This person is already scheduled to join this sequence.');
  }

  function firstSlot(lead: Lead, proposed: number, group = false) {
    const { last } = db
      .prepare(
        "SELECT max(next_send_at) last FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND next_step=0 AND status IN ('QUEUED','SENDING')",
      )
      .get(lead.project_id, lead.id) as { last: number | null };
    const zone = recipientZone(lead.country);
    if (last !== null)
      return nextWorkingSlot(Math.max(proposed, nextContactSlot(last, zone)), zone);
    return group ? nextWorkingSlot(proposed, zone) : proposed;
  }

  /**
   * Throws the reason this contact cannot join this sequence now. A blocked scheduled email
   * records the reason in the audit trail, so it never names the person.
   */
  function contactCanJoin(
    project: Project,
    leadId: number,
    funnel: Funnel,
    contactId: number,
    scheduledId = 0,
  ) {
    const target = contactTarget(project, leadId, contactId);
    const { lead, contact, recipient } = target;
    if (funnel.status !== 'ACTIVE')
      throw new HttpError(
        409,
        'This sequence is not running. A Manager can start it under Sequences.',
      );
    assertCanContact(db, recipient);
    if (
      db
        .prepare(
          'SELECT 1 FROM funnel_enrollments WHERE project_id=? AND funnel_id=? AND lead_id=? AND (contact_id=? OR recipient=?)',
        )
        .get(project.id, funnel.id, lead.id, contact.id, recipient)
    )
      throw new HttpError(409, 'This contact has already been in this sequence.');
    if (
      db
        .prepare(
          "SELECT 1 FROM funnel_enrollments WHERE recipient=? AND status IN ('QUEUED','SENDING')",
        )
        .get(recipient)
    )
      throw new HttpError(409, 'This contact already has an active sequence.');
    assertRoom(project.id, funnel.id, leadId, recipient, scheduledId);
    return target;
  }
  /** The reason this lead (or one of its contacts) cannot start this sequence, or '' when it can. */
  function blockedReason(
    project: Project,
    leadId: number,
    funnel: Funnel,
    contactId?: number,
    scheduledId = 0,
    to = '',
  ) {
    try {
      if (contactId !== undefined) {
        const { recipient } = contactCanJoin(project, leadId, funnel, contactId, scheduledId);
        // Flag fixed follow-up addresses in the picker. The send plan also resolves dynamic fields.
        for (const [index, step] of funnel.steps.entries()) {
          if (index === 0 || isNonEmailStep(step) || !step.to || step.to.includes('{{')) continue;
          assertContactStep(index, stepRecipient(step, recipient), recipient);
        }
        return '';
      }
      const lead = primaryLead(project, leadId, to);
      if (!lead.contact_email) return 'Add a contact email to this lead first.';
      const recipient = recipientKey(lead.contact_email);
      assertCanContact(db, recipient);
      // The primary contact joins a campaign once per lead; a contact already enrolled with the
      // same address, or chosen as the company's default, counts too.
      if (
        db
          .prepare(
            'SELECT 1 FROM funnel_enrollments WHERE project_id=? AND funnel_id=? AND lead_id=? AND (contact_id IS NULL OR as_default=1 OR recipient=?)',
          )
          .get(project.id, funnel.id, lead.id, recipient)
      )
        return 'This company has already been in this sequence.';
      assertRoom(project.id, funnel.id, leadId, recipient, scheduledId);
      // Other people at the company may be in sequences of their own at the same time.
      if (
        db
          .prepare(
            "SELECT 1 FROM funnel_enrollments WHERE ((lead_id=? AND (contact_id IS NULL OR as_default=1)) OR recipient=?) AND status IN ('QUEUED','SENDING')",
          )
          .get(lead.id, recipient)
      )
        return 'This company already has an active sequence.';
      if (funnel.steps.length > 4) return 'This sequence has too many steps.';
      return '';
    } catch (error) {
      return error instanceof HttpError ? error.message : 'This lead cannot join this sequence.';
    }
  }
  /** The project's campaigns as the composer offers them, and which one to pre-select. */
  function campaignOptions(
    project: Project,
    lead: Lead & { stale?: boolean },
    to = '',
    contactId?: number,
  ) {
    const campaigns: CampaignOption[] = (
      db
        .prepare(selectFunnel + ' WHERE f.project_id=? ORDER BY f.id DESC')
        .all(project.id) as StoredFunnel[]
    )
      .map(serialize)
      .map((funnel) => ({
        id: funnel.id,
        name: funnel.name,
        audience: funnel.audience,
        status: funnel.status,
        fit_band: funnel.fit_band,
        stop_on_reply: funnel.stop_on_reply,
        skip_weekends: funnel.skip_weekends,
        steps: funnel.steps.map((step) => ({
          channel: step.channel ?? ('email' as const),
          ...(isNonEmailStep(step) ? { title: step.title || '', note: step.note || '' } : {}),
          subject: step.subject || '',
          html: stepHtml(step),
          delay_days: step.delay_days,
          send_time: step.send_time || '',
          attachment_ids: step.attachment_ids || [],
        })),
        blocked: blockedReason(project, lead.id, funnel, contactId, 0, to),
      }));
    return { campaigns, suggested: suggestCampaign(lead, campaigns) };
  }
  /**
   * Validates, BEFORE the first message is sent by hand, that this lead can start the
   * campaign: eligibility, recipient, every later message's merge fields, and the follow-up
   * times the author picked. Nothing is sent when any of it fails.
   */
  function planCampaign(
    project: Project,
    leadId: number,
    funnelId: number,
    to: string,
    followups: string[] | undefined,
    config: SmtpConfig,
    sender: string,
    contactId: number | null,
    scheduledStart?: number,
    scheduledId = 0,
  ) {
    const start = scheduledStart ?? clock();
    const funnel = getFunnel(project.id, funnelId);
    let lead: Lead;
    if (contactId !== null) {
      lead = contactCanJoin(project, leadId, funnel, contactId, scheduledId).person;
    } else {
      const reason = blockedReason(project, leadId, funnel, undefined, scheduledId, to);
      if (reason) throw new HttpError(409, reason);
      lead = primaryLead(project, leadId, to);
    }
    const recipient = recipientKey(lead.contact_email);
    if (recipientKey(to) !== recipient)
      throw new HttpError(
        400,
        'Send to the selected contact?s saved address, or choose One-off email.',
      );
    for (const [index, step] of funnel.steps.entries()) {
      if (index === 0 || isNonEmailStep(step)) continue;
      const built = compose(step, lead, config, sender, 'check');
      const sendTo = stepRecipient(built, lead.contact_email);
      if (contactId !== null) assertContactStep(index, sendTo, recipient);
      assertCanContact(db, sendTo);
      if (stepHasVariantB(step)) {
        compose(stepForVariant(step, 'B'), lead, config, sender, 'check');
      }
    }
    let times: number[];
    if (followups === undefined) {
      times = [];
      let previous = start;
      for (const step of funnel.steps.slice(1)) {
        const sendTime = step.send_time || (isNonEmailStep(step) ? '09:00' : '');
        const settings = { skipWeekends: funnel.skip_weekends, country: lead.country };
        let next = scheduleNextSend(previous, step.delay_days, sendTime, settings);
        if (scheduledStart !== undefined && next - previous < 12 * hour)
          next = scheduleNextSend(previous, step.delay_days + 1, sendTime, settings);
        if (scheduledStart !== undefined && (next - previous < 12 * hour || next - start > 180 * day))
          throw new HttpError(400, 'Choose follow-up dates at least 12 hours apart within 180 days.');
        times.push(next);
        previous = next;
      }
    } else {
      if (followups.length !== funnel.steps.length - 1)
        throw new HttpError(400, 'Choose a date and time for each follow-up.');
      times = followups.map((value) => Date.parse(value));
      let previous = start;
      for (const time of times) {
        if (!Number.isFinite(time))
          throw new HttpError(400, 'Choose a date and time for each follow-up.');
        if (time - previous < 12 * hour)
          throw new HttpError(
            400,
            'Space each follow-up at least 12 hours after the message before it.',
          );
        if (time - start > 180 * day)
          throw new HttpError(400, 'Schedule follow-ups within the next 180 days.');
        previous = time;
      }
    }
    return { funnel, lead, recipient, contactId, schedule: [null, ...times] as Array<number | null> };
  }
  /** Enrolls the lead with its first message already sent and its follow-ups scheduled. */
  function startCampaign(
    project: Project,
    plan: ReturnType<typeof planCampaign>,
    user: User,
    mailboxId: number | null,
    firstMessageId: number | null,
  ) {
    const next = plan.schedule[1] ?? clock();
    const done = plan.funnel.steps.length <= 1;
    db.transaction(() => {
      assertRoom(project.id, plan.funnel.id, plan.lead.id, plan.recipient);
      const variant = nextVariant(project.id, plan.funnel);
      const enrollment = db.prepare(
        `INSERT INTO funnel_enrollments
        (project_id,funnel_id,lead_id,contact_id,recipient,lead_revision,training_version,account_id,created_by,
         status,next_step,next_send_at,schedule_json,mailbox_id,first_message_id,variant,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)`,
      ).run(
        project.id,
        plan.funnel.id,
        plan.lead.id,
        plan.contactId,
        plan.recipient,
        plan.lead.revision,
        project.active_version,
        user.id,
        user.name,
        done ? 'COMPLETED' : 'QUEUED',
        next,
        JSON.stringify(plan.schedule),
        mailboxId,
        firstMessageId,
        variant,
        new Date(clock()).toISOString(),
        new Date(clock()).toISOString(),
      );
      // The first message left before this enrollment existed; its opens belong to step one.
      db.prepare(
        `UPDATE funnel_message_opens SET enrollment_id=?
        WHERE message_id=? AND project_id=? AND lead_id=? AND enrollment_id=0`,
      ).run(enrollment.lastInsertRowid, firstMessageId, project.id, plan.lead.id);
      touch(project.id, plan.funnel.id);
      audit(
        db,
        project.id,
        user.name,
        'funnel.enrolled',
        plan.lead.name + ' started ' + plan.funnel.name + ' with a hand-sent first message.',
      );
    })();
    return {
      funnel_id: plan.funnel.id,
      funnel_name: plan.funnel.name,
      funnel_status: plan.funnel.status,
      followups: plan.schedule.slice(1).map((time) => (time ? new Date(time).toISOString() : '')),
    };
  }
  /** The project's campaigns as a researched contact's "Add to campaign" offers them. */
  function contactCampaignOptions(project: Project, leadId: number, contactId: number) {
    const contact = readContact(db, project.id, leadId, contactId);
    if (!contact) throw new HttpError(404, 'Contact not found on this lead.');
    const locked = !stageOpen(currentStage(db, project.id, leadId));
    const campaigns: CampaignOption[] = (
      db
        .prepare(selectFunnel + ' WHERE f.project_id=? ORDER BY f.id DESC')
        .all(project.id) as StoredFunnel[]
    )
      .map(serialize)
      .map((funnel) => ({
        id: funnel.id,
        name: funnel.name,
        audience: funnel.audience,
        status: funnel.status,
        fit_band: funnel.fit_band,
        stop_on_reply: funnel.stop_on_reply,
        skip_weekends: funnel.skip_weekends,
        steps: funnel.steps.map((step) => ({
          channel: step.channel ?? ('email' as const),
          ...(isNonEmailStep(step) ? { title: step.title || '', note: step.note || '' } : {}),
          subject: step.subject || '',
          html: stepHtml(step),
          delay_days: step.delay_days,
          send_time: step.send_time || '',
          attachment_ids: step.attachment_ids || [],
        })),
        blocked: blockedReason(project, leadId, funnel, contact.id),
      }));
    return {
      contact: {
        id: contact.id,
        name: contact.name,
        email: locked ? '' : contact.email,
        locked,
      },
      campaigns,
    };
  }
  /**
   * Puts one researched contact into a running campaign. Every message must resolve for this
   * person (their own name and role in the merge fields) and go to their own address, so the
   * sequence can never reach the primary contact or anyone else in their place.
   */
  function enrollContact(
    project: Project,
    funnel: Funnel,
    leadId: number,
    contactId: number,
    user: User,
    group = false,
  ) {
    return db.transaction(() => {
      const { lead, person, recipient } = contactCanJoin(project, leadId, funnel, contactId);
      const { config } = tryPickMailboxForPreview(db, secrets, {
        projectId: project.id,
        brandId: leadEffectiveBrandId(db, lead),
        accountId: user.id,
        accountRole: user.role,
        kind: 'outreach',
        nowMs: clock(),
      });
      funnel.steps.forEach((step, index) => {
        if (isNonEmailStep(step)) return;
        approvedTemplate(db, project.id, user, step);
        const built = compose(step, person, config, config.from_name || user.name, 'check');
        assertContactStep(index, stepRecipient(built, recipient), recipient);
        if (stepHasVariantB(step)) {
          compose(stepForVariant(step, 'B'), person, config, config.from_name || user.name, 'check');
        }
      });
      // When each message is due, the way delivery will schedule it if nothing is held up.
      const schedule: number[] = [];
      let previous = clock();
      for (const step of funnel.steps) {
        const sendTime = step.send_time || (isNonEmailStep(step) ? '09:00' : '');
        previous = scheduleNextSend(previous, step.delay_days, sendTime, {
          skipWeekends: funnel.skip_weekends,
          country: lead.country,
        });
        if (!schedule.length) previous = firstSlot(lead, previous, group);
        schedule.push(previous);
      }
      const variant = nextVariant(project.id, funnel);
      db.prepare(
        `INSERT INTO funnel_enrollments
        (project_id,funnel_id,lead_id,contact_id,recipient,lead_revision,training_version,account_id,created_by,next_send_at,variant,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        project.id,
        funnel.id,
        lead.id,
        contactId,
        recipient,
        lead.revision,
        project.active_version,
        user.id,
        user.name,
        schedule[0],
        variant,
        new Date(clock()).toISOString(),
        new Date(clock()).toISOString(),
      );
      touch(project.id, funnel.id);
      // Counted, not named: a person's name stays out of the audit trail.
      audit(
        db,
        project.id,
        user.name,
        'funnel.enrolled',
        'A contact at ' + lead.name + ' added to ' + funnel.name + '.',
      );
      return {
        enrolled: 1,
        skipped: 0,
        funnel_id: funnel.id,
        funnel_name: funnel.name,
        funnel_status: funnel.status,
        schedule: schedule.map((time) => new Date(time).toISOString()),
      };
    })();
  }

  function install(app: Express) {
    const base = '/api/projects/:projectId/funnels';
    // The editor and every Assistant batch draw from the same per-account window.
    type GenerationSource = { response: Response } | { emailBriefs: string[]; onAdmitted?: () => void };
    const generations = new Map<number, { count: number; resetAt: number }>();
    function reserveGeneration(userId: number, source: GenerationSource) {
      const limit = 20;
      const minutes = 15;
      const nowMs = clock();
      let window = generations.get(userId);
      if (!window || nowMs >= window.resetAt) {
        window = { count: 0, resetAt: nowMs + minutes * 60_000 };
        generations.set(userId, window);
      }
      // Preserve the editor route's draft-8 headers, including Retry-After on refusal.
      if ('response' in source) {
        const res = source.response;
        const reset = Math.ceil((window.resetAt - nowMs) / 1000);
        const name = `"${limit}-in-${minutes}min"`;
        const key = Buffer.from(hash(String(userId)).slice(0, 12)).toString('base64');
        res.append('RateLimit', `${name}; r=${Math.max(0, limit - window.count - 1)}; t=${reset}`);
        res.append('RateLimit-Policy', `${name}; q=${limit}; w=${minutes * 60}; pk=:${key}:`);
        if (window.count >= limit) res.set('Retry-After', String(reset));
      }
      if (window.count >= limit)
        throw new HttpError(429, 'AI sequence generation limit reached. Please retry in 15 minutes.');
      if ('emailBriefs' in source) source.onAdmitted?.();
      window.count++;
    }
    // Resolve membership before role checks so inaccessible projects always return 404.
    app.use(base, (req, _res, next) => {
      projectForWork(db, positiveId(req.params.projectId), req.user);
      next();
    });
    app.post(base + '/generate', adminOnly, async (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      res.json(await generateFunnelDraft(p, req.user, req.body, { response: res }));
    });
    async function generateFunnelDraft(
      p: Project,
      user: User,
      body: unknown,
      source: GenerationSource,
    ) {
      if (!generate)
        throw new HttpError(501, 'AI sequence generation is not enabled on this server.');
      const input = generateFunnelInputSchema.parse(body ?? {});
      reserveGeneration(user.id, source);
      const emailBriefs = 'emailBriefs' in source ? source.emailBriefs : undefined;

      // Read published rubric snapshot if available, falling back to project.rubric.
      let rubric = p.rubric;
      if (p.active_version) {
        const snapRow = db
          .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
          .get(p.id, p.active_version) as { snapshot_json: string } | undefined;
        if (snapRow) {
          try {
            const parsedSnap = JSON.parse(snapRow.snapshot_json) as { rubric?: Project['rubric'] };
            if (parsedSnap?.rubric) rubric = parsedSnap.rubric;
          } catch {
            // Fall back to project.rubric when snapshot JSON cannot be read.
          }
        }
      }

      const mailbox = getProjectMailSettings(db, p.id);
      const hasBookingLink = Boolean((mailbox.booking_link || '').trim());

      const allowedMergeFields = [
        'company',
        'city',
        'country',
        'industry',
        'website',
        'sender_name',
        'why_qualified',
        'best_service',
        ...(input.greeting_style === 'named'
          ? ['contact_first_name', 'contact_name', 'contact_role']
          : []),
        ...(input.angle === 'web_refresh' ? ['site_health_issue'] : []),
        ...(input.angle === 'signal_led'
          ? ['signal_title', 'signal_source', 'signal_date', 'signal_quote']
          : []),
        ...(hasBookingLink ? ['booking_link'] : []),
      ];
      const allowedSet = new Set(allowedMergeFields);

      const brandId = input.brand_id ?? getDefaultBrand(db)?.id ?? null;
      const voiceKit = readBrandVoiceKit(db, brandId);
      const verifiedFacts = verifiedFactsForProject(db, p);

      const write: Generate = emailBriefs
        ? (config, system, input, options) =>
            generate(config, system, JSON.parse(redactResult(JSON.stringify(input))), options)
        : generate;
      const subjectRule = ` Keep every subject (and subject_b) within ${p.subject_max_length} characters.`;
      const raw = await meteredGenerate(db, write, {
        op: 'writing',
        feature: 'drafts',
        task: 'writing',
        projectId: p.id,
        actor: user.name,
      })(
        projectConfig(db, secrets, 'writing', p.id, 'writing'),
        (emailBriefs
          ? generateFunnelPrompt + ' Follow email_briefs_in_order, one brief per email, in order.'
          : generateFunnelPrompt) + subjectRule,
        screenDraftInput({
          project: {
            name: p.name,

            website: p.website,
            summary: rubric?.summary || '',
            services: (rubric?.categories || []).map((c) => ({
              name: c.name,
              description: c.description,
            })),
            criteria: (rubric?.criteria || []).slice(0, 10),
          },
          brand_voice_kit: providerKit(voiceKit),
          request: {
            service_focus: input.service_focus || 'All project services',
            audience: input.audience || 'Qualified B2B leads',
            ...(emailBriefs ? { email_briefs_in_order: emailBriefs } : {}),
            angle: input.angle,
            step_count: input.step_count,
            include_ab_test: input.include_ab_test,
            greeting_style: input.greeting_style,
            fit_band: input.fit_band,
            has_booking_link: hasBookingLink,
          },
          allowed_merge_fields: allowedMergeFields,
        }),
        { op: 'writing' },
      );

      const parsed = generatedFunnelResponseSchema.safeParse(raw);
      if (!parsed.success)
        throw new HttpError(502, 'The AI returned an unusable sequence draft. Nothing was changed.');

      const defaultDelays = [0, 3, 7, 14];
      const defaultTimes = ['09:30', '10:15', '11:00', '09:30'];
      const cleanSubject = (value: string) => value.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      const checkTokens = (textVal: string) => {
        for (const token of mergeFieldsIn(textVal)) {
          if (!allowedSet.has(token)) {
            throw new HttpError(
              502,
              `The AI used an unsupported merge field ({{${token}}}). Please try generating again.`,
            );
          }
        }
      };

      const removedBannedSet = new Set<string>();
      const flaggedNumbersSet = new Set<string>();

      const steps: FunnelStep[] = parsed.data.steps.slice(0, input.step_count).map((s, idx) => {
        const rawSubj = cleanSubject(s.subject);
        const sanitized = sanitizeEmailHtml(s.html, { projectId: p.id });
        const enforced = enforceVoiceKitOnEmail({
          subject: rawSubj,
          html: sanitized,
          projectId: p.id,
          kit: voiceKit,
          verifiedFacts,
        });
        for (const phrase of enforced.flags.removed_banned_phrases) removedBannedSet.add(phrase);
        for (const num of enforced.flags.flagged_numbers) flaggedNumbersSet.add(num);

        const subject = cleanSubject(enforced.subject);
        const html = enforced.html;
        if (!subject || !hasContent(html)) {
          throw new HttpError(
            502,
            `The AI returned an empty message for step ${idx + 1}. Nothing was changed.`,
          );
        }
        checkTokens(subject);
        checkTokens(html);
        const body = emailText(parseEmailHtml(html, { projectId: p.id }))
          .trim()
          .slice(0, 10000);
        const rawDelay = typeof s.delay_days === 'number' ? s.delay_days : defaultDelays[idx];
        const delay_days = idx === 0 ? 0 : Math.max(1, Math.min(90, rawDelay || defaultDelays[idx]));
        const send_time =
          s.send_time && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.send_time.trim())
            ? s.send_time.trim()
            : defaultTimes[idx];

        const step: FunnelStep = {
          channel: 'email',
          delay_days,
          send_time,
          to: '{{contact_email}}',
          subject,
          body,
          html,
        };

        if (input.include_ab_test && idx === 0) {
          const rawSubjectB = s.subject_b ? cleanSubject(s.subject_b) : '';
          const rawHtmlB = s.html_b ? sanitizeEmailHtml(s.html_b, { projectId: p.id }) : '';
          const enforcedB = enforceVoiceKitOnEmail({
            subject: rawSubjectB,
            html: rawHtmlB,
            projectId: p.id,
            kit: voiceKit,
            verifiedFacts,
          });
          for (const phrase of enforcedB.flags.removed_banned_phrases) removedBannedSet.add(phrase);
          for (const num of enforcedB.flags.flagged_numbers) flaggedNumbersSet.add(num);
          const subjectB = rawSubjectB ? cleanSubject(enforcedB.subject) : '';
          const htmlB = rawHtmlB ? enforcedB.html : '';
          if (subjectB) checkTokens(subjectB);
          if (htmlB && hasContent(htmlB)) checkTokens(htmlB);
          if (subjectB || (htmlB && hasContent(htmlB))) {
            if (subjectB) step.subject_b = subjectB;
            if (htmlB && hasContent(htmlB)) {
              step.html_b = htmlB;
              step.body_b = emailText(parseEmailHtml(htmlB, { projectId: p.id }))
                .trim()
                .slice(0, 10000);
            }
          }
        }
        return step;
      });

      const draft: GeneratedFunnelDraft = {
        name: cleanSubject(parsed.data.name).slice(0, 120),
        audience: (parsed.data.audience || input.audience).trim().slice(0, 500),
        fit_band: input.fit_band,
        steps,
        notes: parsed.data.notes.trim().slice(0, 600),
        voice_flags: {
          removed_banned_phrases: [...removedBannedSet],
          flagged_numbers: [...flaggedNumbersSet],
        },
      };
      return draft;
    }
    app.get(base, (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const where = progress(p.id);
      const reached = counts(p.id);
      res.json({
        funnels: listProjectFunnels(db, p.id, req.user, clock(), req.query.focus)
          .map(serialize)
          .map((funnel) => ({
            ...funnel,
            counts: reached.get(funnel.id) || emptyCounts,
            progress: where.get(funnel.id) || {
              waiting: [0, 0, 0, 0],
              replied: 0,
              bounced: 0,
              stopped: 0,
              blocked: 0,
              completed: 0,
              total: 0,
            },
          })),
        delivery_ready: Boolean(
          publicOrigin.startsWith('https://') && hasUsableCopyMailbox(db, p.id),
        ),
      });
    });
    app.post(base, adminOnly, (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      res.status(201).json(createFunnel(p, req.user, req.body));
    });
    function createFunnel(p: Project, user: User, body: unknown, assistantDraft = false) {
      assertDesignedSteps(body);
      const input = (assistantDraft ? extendedDraftSchema : funnelSchema).parse(body);
      for (const step of input.steps) {
        const tpl = approvedTemplate(db, p.id, user, step);
        if (tpl) step.template_revision = tpl.revision;
      }
      const steps = storedSteps(p.id, input.steps);
      const createdAt = now();
      const id = Number(
        db
          .prepare(
            'INSERT INTO funnels (project_id,name,audience,steps_json,stop_on_reply,skip_weekends,track_opens,fit_band,created_at,updated_at,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          )
          .run(
            p.id,
            input.name,
            input.audience,
            JSON.stringify(steps),
            input.stop_on_reply ? 1 : 0,
            input.skip_weekends ? 1 : 0,
            input.track_opens ? 1 : 0,
            input.fit_band,
            createdAt,
            createdAt,
            user.name,
          ).lastInsertRowid,
      );
      audit(db, p.id, user.name, 'funnel.created', input.name);
      return getFunnel(p.id, id);
    }
    function duplicateFunnel(
      p: Project,
      user: User,
      source: Funnel,
      name: string,
      audience: string | undefined,
      delays: number[],
    ) {
      return createFunnel(
        p,
        user,
        {
          name,
          audience: audience ?? source.audience,
          fit_band: source.fit_band,
          skip_weekends: source.skip_weekends,
          stop_on_reply: source.stop_on_reply,
          track_opens: source.track_opens,
          steps: source.steps.map((step, i) => ({
            ...step,
            delay_days: delays[i] ?? step.delay_days,
          })),
        },
        true,
      );
    }
    app.put(base + '/:funnelId', adminOnly, (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      const { revision, ...body } = req.body;
      if (positiveId(revision) !== f.revision)
        throw new HttpError(409, 'The sequence changed. Refresh before saving.');
      if (f.enrolled_count || f.status === 'ACTIVE')
        throw new HttpError(
          409,
          'This sequence is already in use. Create a new sequence to change its messages.',
        );
      assertDesignedSteps(body);
      // The normal editor can save a long assistant draft. Starting still
      // requires the normal four-step validation below.
      const schema =
        f.status === 'DRAFT' && f.steps.length > 4 ? extendedDraftSchema : funnelSchema;
      const input = schema.parse(body);
      for (const step of input.steps) {
        const tpl = approvedTemplate(db, p.id, req.user, step);
        if (tpl) step.template_revision = tpl.revision;
      }
      const steps = storedSteps(p.id, input.steps);
      db.prepare(
        'UPDATE funnels SET name=?,audience=?,steps_json=?,stop_on_reply=?,skip_weekends=?,track_opens=?,fit_band=?,revision=revision+1,updated_at=? WHERE id=? AND project_id=?',
      ).run(
        input.name,
        input.audience,
        JSON.stringify(steps),
        input.stop_on_reply ? 1 : 0,
        input.skip_weekends ? 1 : 0,
        input.track_opens ? 1 : 0,
        input.fit_band,
        now(),
        f.id,
        p.id,
      );
      res.json(getFunnel(p.id, f.id));
    });
    app.patch(base + '/:funnelId', adminOnly, (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      // "Count opens" can change on a funnel that is already in use: it is not part of the
      // sequence a lead was checked against, and only decides what messages not yet sent carry.
      const input = z
        .object({
          status: z.enum(['ACTIVE', 'PAUSED']).optional(),
          track_opens: z.boolean().optional(),
          revision: z.number().int().positive(),
        })
        .strict()
        .refine(
          (value) => value.status !== undefined || value.track_opens !== undefined,
          'Choose a status or whether to count opens.',
        )
        .parse(req.body);
      if (input.revision !== f.revision)
        throw new HttpError(409, 'The sequence changed. Refresh before saving.');
      if (input.status === 'ACTIVE') {
        if (!publicOrigin.startsWith('https://') || !hasUsableCopyMailbox(db, p.id))
          throw new HttpError(
            409,
            'Configure a public HTTPS app origin, this project mailbox and a copy address before starting.',
          );
        funnelSchema.parse({ name: f.name, audience: f.audience, steps: f.steps });
        assertNoStepPlaceholders(p.id, f.steps);
        assertFirstStepGuards(p.id, f.steps);
      }
      const trackOpens = input.track_opens ?? f.track_opens;
      db.prepare(
        'UPDATE funnels SET status=?,track_opens=?,revision=revision+1,updated_at=? WHERE id=? AND project_id=?',
      ).run(input.status ?? f.status, trackOpens ? 1 : 0, now(), f.id, p.id);
      if (input.status)
        audit(db, p.id, req.user.name, 'funnel.' + input.status.toLowerCase(), f.name);
      if (trackOpens !== f.track_opens)
        audit(
          db,
          p.id,
          req.user.name,
          trackOpens ? 'funnel.opens_counted' : 'funnel.opens_not_counted',
          f.name,
        );
      res.json(getFunnel(p.id, f.id));
    });
    app.get(base + '/:funnelId/enrollments', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      const input = z
        .object({ page: z.coerce.number().int().min(1).default(1), search: text(200).default('') })
        .parse(req.query);
      const search = '%' + input.search.replace(/[!%_]/g, '!$&') + '%';
      const where =
        `e.project_id=? AND e.funnel_id=? AND (l.name LIKE ? ESCAPE '!' OR
          (${stageSql} NOT IN (${lockedStages.map((stage) => "'" + stage + "'").join(',')}) AND e.recipient LIKE ? ESCAPE '!'))`;
      const rows = db
        .prepare(
          'SELECT e.*, ' + stageSql + ' lead_stage,l.name lead_name FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id WHERE ' +
            where +
            ' ORDER BY e.id DESC LIMIT 50 OFFSET ?',
        )
        .all(p.id, f.id, search, search, (input.page - 1) * 50) as Array<
        Record<string, unknown> & { paused_at?: string | null; paused_until?: number | null }
      >;
      const nowMs = clock();
      res.json({
        enrollments: rows.map((row) => ({
          ...serializeEnrollment(row),
          paused: Boolean(
            row.status === 'QUEUED' && row.paused_at &&
              (row.paused_until == null || Number(row.paused_until) > nowMs),
          ),
        })),
        total: (
          db
            .prepare(
              'SELECT COUNT(*) n FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id WHERE ' +
                where,
            )
            .get(p.id, f.id, search, search) as { n: number }
        ).n,
      });
    });

    // Re-render on approval. A changed merge value, variant or recipient needs another read.
    app.post(base + '/:funnelId/enrollments/:enrollmentId/approve', async (req, res) => {
      const p = projectForWork(db, positiveId(req.params.projectId), req.user);
      const job = db
        .prepare('SELECT * FROM funnel_enrollments WHERE project_id=? AND funnel_id=? AND id=?')
        .get(p.id, positiveId(req.params.funnelId), positiveId(req.params.enrollmentId)) as
        Job | undefined;
      if (!job) throw new HttpError(404, 'Enrollment not found in this sequence.');
      if (req.user.role !== 'admin' && job.account_id !== req.user.id)
        throw new HttpError(403, 'Only the enroller or a Manager can approve this message.');
      const input = z
        .object({ approval: z.string().length(64).optional() })
        .strict()
        .parse(req.body);
      const verify = () => verifyJob(job, 'QUEUED');
      const step = verify().f.steps[job.next_step];
      if (!step || isNonEmailStep(step)) throw new HttpError(409, 'This step is not an email.');
      const { built, sendTo, html, config } = await renderJob(job, clock(), verify);
      verify();
      const message = { to: sendTo, subject: built.subject, html, text: built.body };
      const first = isFirstEmail(db, p.id, job.lead_id);
      const reason = sendGate(db, {
        ...message,
        config,
        projectId: p.id,
        leadId: job.lead_id,
        first,
      });
      if (reason === addressReason && !input.approval) return void res.json({ reason, to: sendTo });
      if (reason) throw new HttpError(409, reason);
      const approval = deliveryApproval(db, message, config);
      if (!input.approval) {
        // The recipient's private unsubscribe token is issued only at delivery.
        const footer = outreachFooterText(
          config,
          first,
          workspaceFooter(db, config.signature || ''),
          config.from_email,
          publicOrigin + '/unsubscribe/…',
        );
        return void res.json({ approval, to: sendTo, subject: built.subject, text: built.body + footer });
      }
      if (approval !== input.approval) throw new HttpError(409, approvalReason);
      if (
        !db
          .prepare(
            "UPDATE funnel_enrollments SET delivery_approval=?,approved_step=next_step,approved_at=?,approved_by=? WHERE project_id=? AND id=? AND next_step=? AND status='QUEUED'",
          )
          .run(approval, now(), req.user.id, p.id, job.id, job.next_step).changes
      )
        throw new HttpError(409, approvalReason);
      res.json({ ok: true });
    });

    /** Pause one company's sequence until a date (or indefinitely) without affecting other companies. */
    app.post(base + '/:funnelId/enrollments/:enrollmentId/pause', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      const enrollmentId = positiveId(req.params.enrollmentId);
      res.json(pauseEnrollment(p, f, enrollmentId, req.user, req.body));
    });

    function pauseEnrollment(p: Project, f: Funnel, enrollmentId: number, user: User, body: unknown) {
      const input = z
        .object({
          until: z
            .union([z.string().trim().min(1).max(60), z.number().finite(), z.null()])
            .optional()
            .default(null),
          reason: text(300).default(''),
        })
        .strict()
        .parse(body ?? {});
      const row = db
        .prepare(
          'SELECT e.*, ' + stageSql + ' lead_stage,l.name lead_name FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id WHERE e.id=? AND e.project_id=? AND e.funnel_id=?',
        )
        .get(enrollmentId, p.id, f.id) as
        | (Record<string, unknown> & { id: number; lead_id: number; lead_name: string; status: string })
        | undefined;
      if (!row) throw new HttpError(404, 'Enrollment not found in this sequence.');
      if (row.status !== 'QUEUED') {
        throw new HttpError(409, 'Only active queued sequences can be paused.');
      }

      const nowMs = clock();
      let pausedUntil: number | null = null;
      if (input.until !== null) {
        let parsedMs: number;
        if (typeof input.until === 'number') {
          parsedMs = Math.round(input.until);
        } else {
          calendarDay.parse(input.until.slice(0, 10));
          parsedMs = Date.parse(input.until.length === 10 ? input.until + 'T09:00:00.000Z' : input.until);
        }
        if (!Number.isFinite(new Date(parsedMs).getTime()) || parsedMs <= nowMs) {
          throw new HttpError(400, 'Choose a resume date in the future.');
        }
        pausedUntil = parsedMs;
      }

      const stamp = new Date(nowMs).toISOString();
      db.prepare(
        `UPDATE funnel_enrollments
         SET paused_at=?, paused_until=?, paused_by=?, pause_reason=?, updated_at=?
         WHERE id=? AND project_id=? AND funnel_id=? AND status='QUEUED'`,
      ).run(stamp, pausedUntil, user.name, input.reason, stamp, enrollmentId, p.id, f.id);

      audit(
        db,
        p.id,
        user.name,
        'funnel.enrollment_paused',
        `Paused ${row.lead_name} in ${f.name}${pausedUntil ? ' until ' + new Date(pausedUntil).toISOString() : ' indefinitely'}.`,
        user.id,
      );

      const updated = db
        .prepare(
          'SELECT e.*, ' + stageSql + ' lead_stage,l.name lead_name FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id WHERE e.id=? AND e.project_id=? AND e.funnel_id=?',
        )
        .get(enrollmentId, p.id, f.id) as Record<string, unknown>;
      return { ...serializeEnrollment(updated), paused: true };
    }

    /** Resume a paused company's sequence early without waiting for the pause end date. */
    app.post(base + '/:funnelId/enrollments/:enrollmentId/resume', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      const enrollmentId = positiveId(req.params.enrollmentId);
      res.json(resumeEnrollment(p, f, enrollmentId, req.user));
    });

    function resumeEnrollment(p: Project, f: Funnel, enrollmentId: number, user: User) {
      const row = db
        .prepare(
          'SELECT e.*, ' + stageSql + ' lead_stage,l.name lead_name FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id WHERE e.id=? AND e.project_id=? AND e.funnel_id=?',
        )
        .get(enrollmentId, p.id, f.id) as
        | (Record<string, unknown> & {
            id: number;
            lead_name: string;
            status: string;
            paused_at: string | null;
          })
        | undefined;
      if (!row) throw new HttpError(404, 'Enrollment not found in this sequence.');
      if (row.status !== 'QUEUED' || !row.paused_at) {
        throw new HttpError(409, 'This company is not paused in this sequence.');
      }

      const stamp = new Date(clock()).toISOString();
      db.prepare(
        `UPDATE funnel_enrollments
         SET paused_at=NULL, paused_until=NULL, paused_by='', pause_reason='', updated_at=?
         WHERE id=? AND project_id=? AND funnel_id=? AND status='QUEUED'`,
      ).run(stamp, enrollmentId, p.id, f.id);

      audit(
        db,
        p.id,
        user.name,
        'funnel.enrollment_resumed',
        `Resumed ${row.lead_name} in ${f.name}.`,
        user.id,
      );

      const updated = db
        .prepare(
          'SELECT e.*, ' + stageSql + ' lead_stage,l.name lead_name FROM funnel_enrollments e JOIN leads l ON l.id=e.lead_id AND l.project_id=e.project_id WHERE e.id=? AND e.project_id=? AND e.funnel_id=?',
        )
        .get(enrollmentId, p.id, f.id) as Record<string, unknown>;
      return { ...serializeEnrollment(updated), paused: false };
    }
    app.post(base + '/:funnelId/enrollments', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      const input = z
        .object({
          lead_ids: z.array(z.number().int().positive()).min(1).max(100),
          /** One of the lead's researched contacts, mailed instead of its primary contact. */
          contact_id: z.number().int().positive().optional(),
          contact_ids: z.array(z.number().int().positive()).min(1)
            .refine((ids) => ids.length <= 3, contactLimit).optional(),
        })
        .strict()
        .refine(
          (value) =>
            !(value.contact_id && value.contact_ids) &&
            (!(value.contact_id || value.contact_ids) || value.lead_ids.length === 1),
          'Select contacts from one company at a time.',
        )
        .parse(req.body);
      if (input.contact_ids) {
        const ids = input.contact_ids;
        const results = db
          .transaction(() =>
            ids.map((id) => enrollContact(p, f, input.lead_ids[0], id, req.user, ids.length > 1)),
          )
          .immediate();
        return void res.status(201).json({
          ...results[0],
          enrolled: results.length,
          schedules: results.map((r) => r.schedule),
        });
      }
      if (input.contact_id !== undefined)
        return void res
          .status(201)
          .json(enrollContact(p, f, input.lead_ids[0], input.contact_id, req.user));
      res.status(201).json(enrollPrimary(p, f, input.lead_ids, req.user));
    });

    /** The lead as its best saved address receives it, or why a person has to choose. */
    function defaultPerson(p: Project, leadId: number) {
      const saved = db
        .prepare('SELECT * FROM leads WHERE project_id=? AND id=?')
        .get(p.id, leadId) as Lead | undefined;
      if (!saved) throw new HttpError(404, 'Lead not found in this project.');
      const { target, reason } = outreachAddresses(db, saved);
      if (!target) return { person: null, contactId: null, reason };
      const main = target.email.toLowerCase() === saved.contact_email?.trim().toLowerCase();
      const lead = eligible(p, leadId, { allowBounced: !main });
      return {
        person: addressedToTarget(lead, target),
        contactId: targetContactId(saved, target),
        reason,
      };
    }
    function checkPrimary(p: Project, f: Funnel, leadId: number, user: User, pending?: Set<string>) {
      const { person, contactId, reason } = defaultPerson(p, leadId);
      if (!person) {
        const name = eligible(p, leadId, { allowBounced: true }).name;
        throw new HttpError(409, name + ': ' + reason);
      }
      const lead = person;
      const { config } = tryPickMailboxForPreview(db, secrets, {
        projectId: p.id,
        brandId: leadEffectiveBrandId(db, lead),
        accountId: user.id,
        accountRole: user.role,
        kind: 'outreach',
        nowMs: clock(),
      });
      // The primary contact joins a campaign once per lead; a researched contact already
      // enrolled at the same address counts as that too. Any other default address counts as the
      // company: a better one found later must not start it a second time.
      const elsewhere = Number(
        eligible(p, leadId, { allowBounced: true }).contact_email?.trim().toLowerCase() !==
          lead.contact_email.trim().toLowerCase(),
      );
      if (
        db
          .prepare(
            'SELECT 1 FROM funnel_enrollments WHERE project_id=? AND funnel_id=? AND lead_id=? AND (contact_id IS NULL OR as_default=1 OR recipient=lower(trim(?)) OR ?)',
          )
          .get(p.id, f.id, lead.id, lead.contact_email, elsewhere)
      ) {
        return null;
      }
      // Enrollment is keyed to the lead contact for identity checks, but each step may
      // merge to a different address — assert and de-conflict every address that will
      // actually be mailed, not only contact_email.
      const recipient = recipientKey(lead.contact_email);
      assertRoom(p.id, f.id, lead.id, recipient);
      if (
        db
          .prepare(
            "SELECT 1 FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND (contact_id IS NULL OR as_default=1 OR ?) AND status IN ('QUEUED','SENDING')",
          )
          .get(p.id, lead.id, elsewhere)
      )
        throw new HttpError(
          409,
          'This company already has an active sequence for this recipient.',
        );
      const stepRecipients = new Set([recipient]);
      for (const [index, step] of f.steps.entries()) {
        if (isNonEmailStep(step)) continue;
        approvedTemplate(db, p.id, user, step);
        const built = compose(step, lead, config, config.from_name || user.name, 'check');
        // A saved contact's sequence only ever mails that contact.
        if (contactId !== null)
          assertContactStep(index, stepRecipient(built, lead.contact_email), recipient);
        stepRecipients.add(stepRecipient(built, lead.contact_email));
        if (stepHasVariantB(step)) {
          compose(
            stepForVariant(step, 'B'),
            lead,
            config,
            config.from_name || user.name,
            'check',
          );
        }
      }
      for (const stepTo of stepRecipients) {
        assertCanContact(db, stepTo);
        if (pending?.has(stepTo))
          throw new HttpError(409, 'This recipient is already in this selection.');
        if (
          db
            .prepare(
              "SELECT 1 FROM funnel_enrollments WHERE recipient=? AND status IN ('QUEUED','SENDING')",
            )
            .get(stepTo)
        )
          throw new HttpError(
            409,
            'This company already has an active sequence for this recipient.',
          );
      }
      for (const stepTo of stepRecipients) pending?.add(stepTo);
      return { lead, recipient, contactId };
    }

    function previewEnrollment(p: Project, f: Funnel, leadId: number, user: User, pending: Set<string>) {
      return !!checkPrimary(p, f, leadId, user, pending);
    }

    function enrollPrimary(p: Project, f: Funnel, ids: number[], user: User) {
      let skipped = 0;
      const enrolled = db.transaction(() => {
        let count = 0;
        const pending = new Set<string>();
        for (const leadId of new Set(ids)) {
          const checked = checkPrimary(p, f, leadId, user, pending);
          if (!checked) {
            skipped++;
            continue;
          }
          const { lead, recipient, contactId } = checked;
          const variant = nextVariant(p.id, f);
          db.prepare(
            `INSERT INTO funnel_enrollments
            (project_id,funnel_id,lead_id,contact_id,recipient,lead_revision,training_version,account_id,created_by,next_send_at,variant,created_at,updated_at,as_default)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1)`,
          ).run(
            p.id,
            f.id,
            lead.id,
            contactId,
            recipient,
            lead.revision,
            p.active_version,
            user.id,
            user.name,
            firstSlot(
              lead,
              scheduleNextSend(clock(), f.steps[0].delay_days, f.steps[0].send_time, {
                skipWeekends: f.skip_weekends,
                country: lead.country,
              }),
            ),
            variant,
            new Date(clock()).toISOString(),
            new Date(clock()).toISOString(),
          );
          count++;
        }
        if (count) touch(p.id, f.id);
        audit(
          db,
          p.id,
          user.name,
          'funnel.enrolled',
          count + ' leads added to ' + f.name + '.',
        );
        return count;
      })();
      return { enrolled, skipped };
    }

    app.post(base + '/:funnelId/preview', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const f = getFunnel(p.id, positiveId(req.params.funnelId));
      const input = z
        .object({
          lead_id: z.number().int().positive(),
          contact_id: z.number().int().positive().optional(),
          step: z.number().int().min(0).max(3),
          variant: z.enum(['A', 'B']).default('A'),
        })
        .strict()
        .parse(req.body);
      if (!f.steps[input.step]) throw new HttpError(400, 'Message not found.');
      if (isCallStep(f.steps[input.step]))
        throw new HttpError(400, 'This step is a call task. There is nothing to preview.');
      if (isNonEmailStep(f.steps[input.step]))
        throw new HttpError(400, 'This step is not an email. There is nothing to preview.');
      const lead = input.contact_id
        ? contactTarget(p, input.lead_id, input.contact_id).person
        : (defaultPerson(p, input.lead_id).person ?? eligible(p, input.lead_id));
      const { config } = tryPickMailboxForPreview(db, secrets, {
        projectId: p.id,
        brandId: leadEffectiveBrandId(db, lead),
        accountId: req.user.id,
        accountRole: req.user.role,
        kind: 'outreach',
        nowMs: clock(),
      });
      const step = stepForVariant(f.steps[input.step], input.variant);
      const built = compose(step, lead, config, config.from_name || req.user.name, 'preview');
      res.json({
        to: stepRecipient(built, lead.contact_email),
        subject: built.subject,
        body: built.body,
        html:
          built.html ||
          (config.signatureDesign
            ? renderEmail({
                body: built.body,
                fromName: config.from_name,
                fromEmail: config.from_email,
                ...messageSignature(db, p.id, lead.id, config),
                leadName: lead.name,
              })
            : ''),
        attachments: fileMeta(db, p.id, step.attachment_ids || []),
      });
    });
    app.post('/api/projects/:projectId/leads/:leadId/outreach-events', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      const input = z
        .object({
          outcome: z.enum(['REPLIED', 'INTERESTED', 'CONVERTED', 'STOPPED', 'UNSUBSCRIBED']),
          notes: requiredText(2000).min(5),
        })
        .strict()
        .parse(req.body);
      recordOutcome(db, p, positiveId(req.params.leadId), input.outcome, input.notes, req.user.name);
      res.status(201).json({ ok: true });
    });
    /** Which campaigns a researched contact can join now, and why not where they cannot. */
    app.get('/api/projects/:projectId/leads/:leadId/contacts/:contactId/campaigns', (req, res) => {
      const p = getProject(db, positiveId(req.params.projectId), req.user);
      res.json(
        contactCampaignOptions(p, positiveId(req.params.leadId), positiveId(req.params.contactId)),
      );
    });
    return {
      generateFunnelDraft,
      createFunnel,
      duplicateFunnel,
      getFunnel,
      previewEnrollment,
      enrollPrimary,
      pauseEnrollment,
      resumeEnrollment,
    };
  }

  let running = false;
  function verifyJob(job: Job, expectedStatus: 'QUEUED' | 'SENDING') {
    const account = db
      .prepare('SELECT id,username,name,role FROM accounts WHERE id=? AND active=1')
      .get(job.account_id) as User | undefined;
    if (!account) throw new HttpError(409, 'The enrolling account is inactive.');
    if (account.role === 'sales')
      throw new HttpError(
        409,
        'The person who started this sequence can no longer send outreach.',
      );
    const p = projectForWork(db, job.project_id, account);
    const f = getFunnel(p.id, job.funnel_id);
    const current = db
      .prepare('SELECT status, paused_at, paused_until,delivery_approval,approved_step,next_step FROM funnel_enrollments WHERE id=? AND project_id=?')
      .get(job.id, p.id) as
      | { status: string; paused_at: string | null; paused_until: number | null;
          delivery_approval: string | null; approved_step: number | null; next_step: number }
      | undefined;
    if (!current || f.status !== 'ACTIVE' || current.status !== expectedStatus)
      throw new HttpError(409, 'The sequence was paused or stopped.');
    if (expectedStatus === 'SENDING' && (!current.delivery_approval ||
        current.delivery_approval !== job.delivery_approval || current.approved_step !== current.next_step))
      throw new HttpError(409, approvalReason);
    if (enrollmentPaused(current, clock())) {
      throw new HttpError(409, 'This company is paused in this sequence.');
    }
    const step = f.steps[job.next_step];
    if (step) approvedTemplate(db, p.id, account, step);
    // A false branch ends the enrollment, including task, call and stop steps.
    // Mailbox-generated outcome events also include automatic replies, so use the classified messages.
    if (
      step?.condition === 'if_no_reply' &&
      db
        .prepare(
          `
      SELECT 1 FROM funnel_enrollments e WHERE e.project_id=? AND e.id=? AND (
        EXISTS(SELECT 1 FROM incoming_messages i WHERE i.project_id=e.project_id AND i.lead_id=e.lead_id
          AND i.received_at>=e.created_at AND coalesce(i.reply_category,'')<>'OUT_OF_OFFICE')
        OR EXISTS(SELECT 1 FROM outreach_events o WHERE o.project_id=e.project_id AND o.lead_id=e.lead_id
          AND o.created_at>=e.created_at AND o.created_by<>'Mailbox' AND o.outcome IN ('REPLIED','INTERESTED','CONVERTED'))
      )`,
        )
        .get(p.id, job.id)
    )
      throw new SequenceStop('REPLIED', 'A reply was received before this conditional step.');
    if (
      job.contact_id === null &&
      db
        .prepare(
          `SELECT 1 FROM funnel_enrollments e JOIN leads l ON l.project_id=e.project_id AND l.id=e.lead_id
          WHERE e.project_id=? AND e.id=? AND l.contacts_erased_at>=e.created_at
            AND e.recipient NOT IN (lower(trim(l.contact_email)),lower(trim(l.company_email)))
            AND NOT EXISTS (SELECT 1 FROM lead_website_emails w WHERE w.project_id=l.project_id AND w.lead_id=l.id AND w.email=e.recipient AND w.not_seen_at IS NULL)`,
        )
        .get(p.id, job.id)
    )
      throw new SequenceStop(
        'CONTACT_ERASED',
        'The address this sequence was for was erased from the lead, so it stopped. It is never sent to anyone else instead.',
      );
    // With stop-on-reply turned off, a reply keeps the sequence going. Every other
    // recorded response, an opt-out or a bounce still stops it.
    const company =
      job.contact_id === null ? companyRecipient(p.id, job.lead_id, job.recipient) : null;
    const lead = eligible(p, job.lead_id, {
      allowReplied: !f.stop_on_reply,
      allowBounced: job.contact_id !== null || !!company,
    });
    const changed = () =>
      new HttpError(
        409,
        'Lead, recipient or training changed after enrollment. Review this lead before contacting again.',
      );
    if (lead.revision !== job.lead_revision || p.active_version !== job.training_version)
      throw changed();
    if (job.contact_id !== null) {
      // A contact's sequence is checked against that person's own row, and only that
      // row: whatever happened to them, it stops rather than mailing the primary contact.
      const contact = readContact(db, p.id, lead.id, job.contact_id);
      if (!contact)
        throw new SequenceStop(
          'CONTACT_ERASED',
          'The person this sequence was for was erased from the lead, so it stopped. It is never sent to anyone else instead.',
        );
      if (contactKey(contact.email) !== job.recipient)
        throw new SequenceStop(
          'CONTACT_CHANGED',
          'This person’s email address changed after they joined, so the sequence stopped. Add them again to use the new address.',
        );
      return { account, f, lead: addressedTo(lead, contact) };
    }
    if (company)
      return {
        account,
        f,
        lead: addressedToTarget(lead, { email: company.contact_email, name: '', role: '' }),
      };
    if (recipientKey(lead.contact_email) !== job.recipient) throw changed();
    return { account, f, lead };
  }
  async function renderJob(job: Job, time: number, verify: () => ReturnType<typeof verifyJob>) {
    const { account, f, lead } = verify();
    const picked = pickMailbox(db, secrets, {
      projectId: job.project_id,
      brandId: leadEffectiveBrandId(db, lead),
      accountId: account.id,
      accountRole: account.role,
      kind: 'outreach',
      pinnedMailboxId: job.mailbox_id ?? undefined,
      nowMs: time,
    });
    const config = picked.config;
    if (!publicOrigin.startsWith('https://') || !config.copy_to)
      throw new HttpError(409, 'Public origin or copy address is missing.');
    const rawStep = f.steps[job.next_step];
    if (!rawStep) throw new HttpError(409, 'The sequence is complete.');
    const step = stepForVariant(rawStep, job.variant === 'B' ? 'B' : 'A');
    let sendStep = step;
    if (step.attach_company_image) {
      const { image } = await createCompanyImage(
        db,
        projectForWork(db, job.project_id, account),
        lead,
        account,
      );
      verify();
      if (!step.html?.includes('{{company_image}}'))
        throw new HttpError(409, 'The image placeholder is missing.');
      sendStep = {
        ...step,
        html: step.html.replace(
          '{{company_image}}',
          `<img src="${image.url}" alt="${image.facts.headline}" width="560">`,
        ),
      };
    }
    const built = compose(sendStep, lead, config, config.from_name);
    if (step.attach_company_image && !built.inlineCount)
      throw new HttpError(409, 'The company image could not be attached.');
    const sendTo = stepRecipient(built, job.recipient);
    const html =
      built.html ||
      renderEmail({
        body: built.body,
        fromName: config.from_name,
        fromEmail: config.from_email,
        ...messageSignature(db, lead.project_id, lead.id, config),
        leadName: lead.name,
        includeFooter: false,
      });
    return { account, f, lead, step, built, sendTo, html, config, picked };
  }

  function processDueNonEmailSteps(time: number) {
    const dueSteps = db
      .prepare(
        `SELECT e.* FROM funnel_enrollments e
         JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
         WHERE f.status='ACTIVE' AND e.status='QUEUED' AND e.paused_at IS NULL AND e.next_send_at<=?
            AND NOT EXISTS (SELECT 1 FROM leads held WHERE held.project_id=e.project_id AND held.id=e.lead_id AND held.outreach_hold IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=e.project_id AND p.archived_at IS NOT NULL)
           AND json_extract(f.steps_json, '$[' || e.next_step || '].channel') IN ('call','task','stop')
         ORDER BY e.next_send_at, e.id
         LIMIT 50`,
      )
      .all(time) as Job[];
    const stamp = new Date(time).toISOString();
    for (const stepJob of dueSteps) {
      db.transaction(() => {
        const current = db
          .prepare('SELECT status, paused_at FROM funnel_enrollments WHERE id=? AND project_id=?')
          .get(stepJob.id, stepJob.project_id) as
          | { status: string; paused_at: string | null }
          | undefined;
        if (!current || current.status !== 'QUEUED' || current.paused_at !== null) return;
        const funnelRow = db
          .prepare('SELECT status FROM funnels WHERE id=? AND project_id=?')
          .get(stepJob.funnel_id, stepJob.project_id) as { status: string } | undefined;
        if (!funnelRow || funnelRow.status !== 'ACTIVE') return;
        try {
          const { f, lead } = verifyJob(stepJob, 'QUEUED');
          const step = f.steps[stepJob.next_step];
          if (!step || !isNonEmailStep(step)) return;

          if (isStopStep(step)) {
            const stopReason =
              (step.note || '').trim() || 'Stopped automatically after no reply.';
            db.prepare(
              `UPDATE funnel_enrollments
               SET status='STOPPED', stop_cause='NO_REPLY_STOP', reason=?, updated_at=?
               WHERE id=? AND project_id=? AND status='QUEUED'`,
            ).run(stopReason, stamp, stepJob.id, stepJob.project_id);
            audit(
              db,
              stepJob.project_id,
              'System',
              'funnel.stopped_no_reply',
              `${lead.name} reached the stop step in ${f.name}.`,
            );
            return;
          }

          const assigneeId = lead.assigned_to ?? stepJob.account_id;
          if (isCallStep(step)) {
            db.prepare(
              `INSERT OR IGNORE INTO sequence_tasks
                (project_id,lead_id,enrollment_id,funnel_id,step,kind,title,note,assignee_id,due_at,status,created_at)
               VALUES (?,?,?,?,?,'CALL',?,?,?,?,'OPEN',?)`,
            ).run(
              stepJob.project_id,
              stepJob.lead_id,
              stepJob.id,
              stepJob.funnel_id,
              stepJob.next_step,
              (step.title || '').trim() || 'Call',
              (step.note || '').trim(),
              assigneeId,
              time,
              stamp,
            );
          } else if (isTaskStep(step)) {
            const already = db
              .prepare(
                'SELECT 1 FROM sequence_step_tasks WHERE project_id=? AND enrollment_id=? AND step=?',
              )
              .get(stepJob.project_id, stepJob.id, stepJob.next_step);
            // The inner savepoint rolls back the task if its mapping fails. The outer
            // transaction can then block the step without committing an orphan task.
            if (!already) db.transaction(() => {
              const taskTitle = ((step.title || '').trim() || 'Follow-up task').slice(0, 160);
              const taskId = Number(
                db
                  .prepare(
                    `INSERT INTO tasks
                      (project_id,lead_id,owner_id,title,due_at,created_by_id,created_by,created_at,updated_at)
                     VALUES (?,?,?,?,?,?,?,?,?)`,
                  )
                  .run(
                    stepJob.project_id,
                    stepJob.lead_id,
                    assigneeId,
                    taskTitle,
                    stamp,
                    stepJob.account_id,
                    stepJob.created_by,
                    stamp,
                    stamp,
                  ).lastInsertRowid,
              );
              db.prepare(
                `INSERT INTO sequence_step_tasks
                  (project_id,lead_id,enrollment_id,funnel_id,step,task_id,created_at)
                 VALUES (?,?,?,?,?,?,?)`,
              ).run(
                stepJob.project_id,
                stepJob.lead_id,
                stepJob.id,
                stepJob.funnel_id,
                stepJob.next_step,
                taskId,
                stamp,
              );
            })();
          }

          const next = stepJob.next_step + 1;
          const nextStep = f.steps[next];
          const chosen = parseSchedule(stepJob.schedule_json)[next];
          const nextSendAt =
            chosen ??
            (nextStep
              ? scheduleNextSend(
                  Math.max(time, clock()),
                  nextStep.delay_days,
                  nextStep.send_time || (isNonEmailStep(nextStep) ? '09:00' : ''),
                  { skipWeekends: f.skip_weekends, country: lead.country },
                )
              : Math.max(time, clock()));
          db.prepare(
            `UPDATE funnel_enrollments SET next_step=?,status=?,next_send_at=?,updated_at=?
             WHERE id=? AND project_id=? AND status='QUEUED'`,
          ).run(
            next,
            next === f.steps.length ? 'COMPLETED' : 'QUEUED',
            nextSendAt,
            stamp,
            stepJob.id,
            stepJob.project_id,
          );
        } catch (error) {
          if (error instanceof SequenceStop) {
            db.prepare(
              `UPDATE funnel_enrollments SET status='STOPPED',stop_cause=?,reason=?,updated_at=?
               WHERE id=? AND project_id=? AND status='QUEUED'`,
            ).run(error.stopCause, error.message, now(), stepJob.id, stepJob.project_id);
            return;
          }
          const reason =
            error instanceof HttpError
              ? error.message
              : 'Sequence step failed; inspect this lead before retrying.';
          if (!(error instanceof HttpError)) {
            console.error(
              '[mail] Unexpected non-email step error for enrollment ' + stepJob.id + ':',
              error,
            );
          }
          db.prepare(
            `UPDATE funnel_enrollments SET status='BLOCKED',reason=?,updated_at=?
             WHERE id=? AND project_id=? AND status='QUEUED'`,
          ).run(reason, now(), stepJob.id, stepJob.project_id);
        }
      })();
    }
  }
  // Only a saved contact can share a company with a second sequence recipient.
  // Older primary-only enrollments may contain a superseded company address.
  function deliverySlot(job: Job, time: number, country: string) {
    const multiple = db.prepare(
      `SELECT 1 FROM funnel_enrollments WHERE project_id=@project AND lead_id=@lead
         AND recipient<>@recipient AND (contact_id IS NOT NULL OR @contact IS NOT NULL)
         AND status IN ('QUEUED','SENDING','COMPLETED')
       UNION ALL SELECT 1 FROM scheduled_emails WHERE project_id=@project AND lead_id=@lead
         AND lower(trim(to_email))<>@recipient AND (contact_id IS NOT NULL OR @contact IS NOT NULL)
         AND reply_to_message_id IS NULL AND status IN ('SCHEDULED','SENDING','SENT') LIMIT 1`,
    ).get({
      project: job.project_id, lead: job.lead_id, recipient: job.recipient, contact: job.contact_id,
    });
    return contactDeliverySlot(
      db, job.project_id, job.lead_id, job.recipient, time, recipientZone(country),
      multiple ? 'scheduled' : 'individual',
    );
  }

  async function tick(time = clock()) {
    if (running) return;
    running = true;
    try {
      outreach.recover(time);
      // Auto-resume per-company pauses whose resume date has arrived.
      db.prepare(
        `UPDATE funnel_enrollments
         SET paused_at=NULL, paused_until=NULL, paused_by='', pause_reason='', updated_at=?
         WHERE status='QUEUED' AND paused_at IS NOT NULL AND paused_until IS NOT NULL AND paused_until<=?
           AND EXISTS (SELECT 1 FROM projects p WHERE p.id=funnel_enrollments.project_id AND p.archived_at IS NULL)`,
      ).run(new Date(time).toISOString(), time);
      // Process due call/task/stop steps before email selection without consuming the per-minute email slot.
      processDueNonEmailSteps(time);
      const job = db.transaction(() => {
        // Across processes/restarts: one send a minute across the workspace, while the per-project
        // key still spaces each project's own sends even if the previous send failed.
        const slotKey = (projectId: number) => 'funnel_last_tick:' + projectId;
        const paced = db.prepare('SELECT value FROM meta WHERE key=?');
        // A project with no healthy mailbox (active, configured, and enabled inbox not failing)
        // cannot send anything yet.
        const due = db
          .prepare(
            `SELECT DISTINCT e.project_id FROM funnel_enrollments e
            JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
          WHERE f.status='ACTIVE' AND e.status='QUEUED' AND e.paused_at IS NULL AND e.next_send_at<=?
            AND NOT EXISTS (SELECT 1 FROM leads held WHERE held.project_id=e.project_id AND held.id=e.lead_id AND held.outreach_hold IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=e.project_id AND p.archived_at IS NOT NULL)
            AND COALESCE(json_extract(f.steps_json, '$[' || e.next_step || '].channel'), 'email')='email'
            AND e.approved_step=e.next_step AND e.delivery_approval IS NOT NULL
            AND ${inboxHealthySql('e.project_id')}
            AND EXISTS (SELECT 1 FROM mailboxes m WHERE m.project_id=e.project_id AND m.active=1
              AND m.smtp_host<>'' AND m.from_email<>'' AND m.smtp_password<>''
              AND m.paused_at IS NULL
              AND m.spf_status<>'fail' AND m.dkim_status<>'fail' AND m.dmarc_status<>'fail')`,
          )
          .all(time) as Array<{ project_id: number }>;
        const ready = due
          .map((row) => row.project_id)
          .filter((projectId) => {
            const slot = paced.get(slotKey(projectId)) as { value: string } | undefined;
            return !slot || time - Number(slot.value) >= 60_000;
          });
        if (!ready.length) return;
        // Scan up to 200 due candidates in order; skip jobs whose mailboxes have reached today's
        // cap (or are otherwise not ready), leaving them QUEUED and untouched until a mailbox frees up.
        const candidates = db
          .prepare(
            `SELECT e.* FROM funnel_enrollments e JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
          WHERE f.status='ACTIVE' AND e.status='QUEUED' AND e.paused_at IS NULL AND e.next_send_at<=?
            AND NOT EXISTS (SELECT 1 FROM leads held WHERE held.project_id=e.project_id AND held.id=e.lead_id AND held.outreach_hold IS NOT NULL)
            AND COALESCE(json_extract(f.steps_json, '$[' || e.next_step || '].channel'), 'email')='email'
            AND e.approved_step=e.next_step AND e.delivery_approval IS NOT NULL
            AND e.project_id IN (${ready.map(() => '?').join(',')})
          ORDER BY e.next_send_at,e.id LIMIT 200`,
          )
          .all(time, ...ready) as Job[];
        const accountStmt = db.prepare(
          'SELECT id,username,name,role FROM accounts WHERE id=? AND active=1',
        );
        const leadStmt = db.prepare(
          'SELECT id,project_id,brand_id,country FROM leads WHERE id=? AND project_id=?',
        );
        let selected: Job | undefined;
        let waitingForCap = 0;
        for (const candidate of candidates) {
          const account = accountStmt.get(candidate.account_id) as User | undefined;
          const leadRow = leadStmt.get(candidate.lead_id, candidate.project_id) as
            | { id: number; project_id: number; brand_id: number | null; country: string }
            | undefined;
          if (!account || account.role === 'sales' || !leadRow) {
            selected = candidate;
            break;
          }
          const slot = deliverySlot(candidate, time, leadRow.country);
          if (slot > time) {
            db.prepare(
              "UPDATE funnel_enrollments SET next_send_at=? WHERE project_id=? AND id=? AND status='QUEUED'",
            ).run(slot, candidate.project_id, candidate.id);
            continue;
          }
          try {
            pickMailbox(db, secrets, {
              projectId: candidate.project_id,
              brandId: leadEffectiveBrandId(db, leadRow),
              accountId: account.id,
              accountRole: account.role,
              kind: 'outreach',
              pinnedMailboxId: candidate.mailbox_id ?? undefined,
              nowMs: time,
            });
            selected = candidate;
            break;
          } catch (err) {
            if (err instanceof DailyCapReachedError) {
              waitingForCap++;
              continue;
            }
            if (err instanceof HttpError && err.status === 409) {
              continue;
            }
            throw err;
          }
        }
        if (!selected) {
          if (waitingForCap > 0) {
            console.info(
              `[mail] ${waitingForCap} due sequence message(s) waiting for daily mailbox cap.`,
            );
          }
          return;
        }
        db.prepare(
          'INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        ).run(slotKey(selected.project_id), String(time));
        db.prepare(
          "UPDATE funnel_enrollments SET status='SENDING',updated_at=? WHERE id=? AND project_id=?",
        ).run(now(), selected.id, selected.project_id);
        return selected;
      })();
      if (!job) return;
      try {
        const verify = () => verifyJob(job, 'SENDING');
        const { account, f, lead, step, built, sendTo, html, config, picked } = await renderJob(
          job,
          time,
          verify,
        );
        // A contact's sequence mails that person and nobody else (checked at enrollment too).
        if (job.contact_id !== null && sendTo !== job.recipient)
          throw new SequenceStop(
            'CONTACT_CHANGED',
            'A message in this sequence is addressed to someone other than the person who joined, so it stopped.',
          );
        // verify() only proves the lead contact still matches enrollment; the step may mail
        // a different merged address, so re-check suppression and the three-email limit on
        // the address that will actually leave the mailbox (before outreach reserves a slot).
        assertCanContact(db, sendTo);
        const firstEmail = isFirstEmail(db, job.project_id, job.lead_id);
        if (firstEmail) {
          const guardError = firstEmailProblems({
            subject: built.subject,
            text: built.body,
            html: built.bodyHtml,
            attachments: built.attachmentCount,
            inline_images: built.inlineCount,
            designed: built.designed,
          }, { rules: firstEmailRules(db, job.project_id) }).find((problem) => problem.severity === 'error');
          if (guardError) throw new HttpError(400, guardError.message);
        }
        const deliveryKey = 'funnel:' + job.id + ':' + job.next_step;
        await outreach.send({
          approval: job.delivery_approval,
          projectId: job.project_id,
          leadId: job.lead_id,
          contactId: job.contact_id,
          actor: job.created_by,
          sentByAccountId: job.account_id,
          kind: 'outreach',
          actorId: job.account_id,
          config,
          to: sendTo,
          subject: built.subject,
          text: built.body,
          html,
          files: built.files,
          deliveryKey,
          sequenceOpens: {
            enabled: f.track_opens,
            enrollmentId: job.id,
            step: job.next_step,
          },
          templateId: step.template_id,
          templateRevision: step.template_revision,
          nowMs: time,
          beforeSend: () => {
            // Do not call assertCanContact here: outreach already reserved a SENDING row,
            // which counts toward the three-email limit and would falsely block the 3rd send.
            const { lead: current } = verify();
            const nowMs = Math.max(time, clock());
            const slot = deliverySlot({ ...job, recipient: sendTo }, nowMs, current.country);
            if (slot > nowMs) throw new DeliveryHold('Waiting for the next contact slot.', slot);
            const again = compose(step, current, config, config.from_name, 'check');
            if (stepRecipient(again, job.recipient) !== sendTo)
              throw new HttpError(
                409,
                'Lead, recipient or training changed after enrollment. Review this lead before contacting again.',
              );
          },
        });
        const next = job.next_step + 1;
        const nextStep = f.steps[next];
        // A time the author picked for this follow-up wins over the funnel's own delay.
        const chosen = parseSchedule(job.schedule_json)[next];
        db.prepare(
          `UPDATE funnel_enrollments SET next_step=?,status=?,next_send_at=?,mailbox_id=COALESCE(mailbox_id,?),updated_at=?
          WHERE id=? AND project_id=? AND status='SENDING'`,
        ).run(
          next,
          next === f.steps.length ? 'COMPLETED' : 'QUEUED',
          chosen ??
            scheduleNextSend(
              Math.max(time, clock()),
              nextStep?.delay_days || 0,
              nextStep ? nextStep.send_time || (isNonEmailStep(nextStep) ? '09:00' : '') : '',
              { skipWeekends: f.skip_weekends, country: lead.country },
            ),
          picked.mailbox_id,
          now(),
          job.id,
          job.project_id,
        );
      } catch (error) {
        if (error instanceof DailyCapReachedError || error instanceof DeliveryHold) {
          let resume = (error instanceof DeliveryHold && error.resumeAt) || 0;
          if (resume) {
            const { skip_weekends, country } = db
              .prepare(
                `SELECT f.skip_weekends,l.country FROM funnels f JOIN leads l ON l.project_id=f.project_id
                WHERE f.id=? AND f.project_id=? AND l.id=?`,
              )
              .get(job.funnel_id, job.project_id, job.lead_id) as { skip_weekends: number; country: string };
            resume = scheduleNextSend(resume, 0, '', { skipWeekends: !!skip_weekends, country });
          }
          db.prepare(
            `UPDATE funnel_enrollments SET status='QUEUED',next_send_at=max(next_send_at,?),updated_at=?
            WHERE id=? AND project_id=? AND status='SENDING'`,
          ).run(resume, now(), job.id, job.project_id);
          return;
        }
        if (error instanceof SequenceStop) {
          // The erasure left the address alone while this message was being sent.
          db.prepare(
            `UPDATE funnel_enrollments SET status='STOPPED',stop_cause=@cause,reason=@reason,updated_at=@at,
              recipient=CASE WHEN @cause='CONTACT_ERASED' AND ${unlogged}
                THEN 'erased contact ' || id ELSE recipient END
            WHERE id=@id AND project_id=@project AND status='SENDING'`,
          ).run({
            cause: error.stopCause,
            reason: error.message,
            at: now(),
            id: job.id,
            project: job.project_id,
          });
          return;
        }
        const blocked = db.prepare(
          `UPDATE funnel_enrollments SET status='BLOCKED',reason=?,updated_at=?
          WHERE id=? AND project_id=? AND status='SENDING'`,
        );
        if (!(error instanceof HttpError))
          // The enrollment keeps a generic reason, but an unexpected cause must not vanish:
          // without this, a blocked sequence has no explanation anywhere.
          console.error(
            '[mail] Delivery failed for enrollment ' + job.id + ':',
            (error as { code?: string; name?: string })?.code ||
              (error as { name?: string })?.name ||
              'UnknownError',
          );
        blocked.run(
          error instanceof HttpError
            ? error.message
            : 'Delivery stopped. Check mailbox settings and lead eligibility.',
          now(),
          job.id,
          job.project_id,
        );
      }
    } finally {
      running = false;
    }
  }
  return { install, tick, campaignOptions, planCampaign, startCampaign, compose, counts };
}
