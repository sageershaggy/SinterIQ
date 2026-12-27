import { recipients, messageRecipients } from './contact-mail';
import { generatedFlags, snapshot, uneditedGeneration } from './draft-review';
import type { Express } from 'express';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { assertStageOpen } from './gate';
import { approvedTemplate } from './template-access';
import { maxEmailHtml, sanitizeEmailHtml } from '../shared/email-html';
import { HttpError, positiveId } from './validation';
import type { Lead, Project, User } from '../shared/types';

// Drafts may contain incomplete URLs and empty fields. Sending still applies the strict renderer.
const draftString = z.string().max(4000);
const draftBlocks = z
  .array(
    z.discriminatedUnion('type', [
      z
        .object({
          type: z.literal('heading'),
          text: draftString,
          level: z.enum(['h1', 'h2']),
          align: z.enum(['left', 'center']),
        })
        .strict(),
      z
        .object({ type: z.literal('text'), text: draftString, align: z.enum(['left', 'center']) })
        .strict(),
      z
        .object({
          type: z.literal('button'),
          label: draftString,
          url: draftString,
          align: z.enum(['left', 'center']),
        })
        .strict(),
      z
        .object({
          type: z.literal('image'),
          url: draftString,
          alt: draftString,
          width: z.number().int().min(40).max(560),
        })
        .strict(),
      z.object({ type: z.literal('quote'), text: draftString, cite: draftString }).strict(),
      z.object({ type: z.literal('divider') }).strict(),
      z.object({ type: z.literal('spacer'), size: z.enum(['small', 'medium', 'large']) }).strict(),
    ]),
  )
  .max(60);
const draftSchema = z
  .object({
    revision: z.number().int().min(0),
    to: z.string().max(200),
    contacts: recipients.optional(),
    contact_id: z.number().int().positive().optional(),
    subject: z.string().max(200),
    preview_text: z.string().max(200),
    // Drafts from the block editor keep their blocks; the rich-text editor saves HTML.
    blocks: draftBlocks.optional(),
    html: z.string().max(maxEmailHtml).optional(),
    reply_to_message_id: z.number().int().positive().optional(),
    template_id: z.number().int().positive().nullable().optional(),
    template_revision: z.number().int().positive().nullable().optional(),
    funnel_id: z.number().int().positive().nullable().optional(),
    attachment_ids: z.array(z.number().int().positive()).max(10).optional(),
    followups: z.array(z.string().max(40)).max(3).optional(),
  })
  .strict();

function draftLead(db: DB, projectId: number, leadId: number) {
  const lead = db
    .prepare(
      'SELECT id,project_id,contact_email,contact_name,contact_role FROM leads WHERE project_id=? AND id=?',
    )
    .get(projectId, leadId) as
    Pick<Lead, 'id' | 'project_id' | 'contact_email' | 'contact_name' | 'contact_role'> | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found.');
  return lead;
}

export function savedDraft(db: DB, projectId: number, leadId: number, accountId: number) {
  const row = db
    .prepare(
      'SELECT revision,document_json,updated_at,ai_unapproved,ai_approved_at,approval_hash,voice_flags_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?',
    )
    .get(projectId, leadId, accountId) as
    | {
        ai_unapproved: number;
        ai_approved_at: string | null;
        approval_hash: string | null;
        voice_flags_json: string;
        revision: number;
        document_json: string;
        updated_at: string;
      }
    | undefined;
  const document = row ? JSON.parse(row.document_json) : null;
  let needsReview = !!row?.ai_unapproved;
  if (row?.ai_approved_at) {
    // Keep a stale draft editable and let the sender approve it again without changing the text.
    const lead = draftLead(db, projectId, leadId);
    try {
      const selected = messageRecipients(db, lead, document);
      needsReview ||= row.approval_hash !== snapshot(document, selected);
    } catch (error) {
      if (!(error instanceof HttpError && [400, 409].includes(error.status))) throw error;
      needsReview = true;
    }
  }
  return {
    ai_unapproved: needsReview,
    ai_approved_at: needsReview ? null : (row?.ai_approved_at ?? null),
    voice_flags:
      row?.voice_flags_json && row.voice_flags_json !== '{}'
        ? JSON.parse(row.voice_flags_json)
        : null,
    revision: row?.revision || 0,
    document,
    updated_at: row?.updated_at || null,
  };
}

/** Recipient lists are captured at creation, then access is checked again on every read. */
export function notifyLead(
  db: DB,
  projectId: number,
  leadId: number,
  kind: string,
  title: string,
  accountId?: number,
) {
  db.prepare(
    `INSERT INTO notifications (account_id,project_id,lead_id,kind,title,created_at)
    SELECT a.id,?,?,?,?,? FROM accounts a
    WHERE a.active=1 AND (? IS NULL OR a.id=?)
    AND (a.role='admin' OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=? AND m.account_id=a.id))
    AND EXISTS (SELECT 1 FROM leads l WHERE l.project_id=? AND l.id=?)`,
  ).run(
    projectId,
    leadId,
    kind,
    title.slice(0, 300),
    now(),
    accountId ?? null,
    accountId ?? null,
    projectId,
    projectId,
    leadId,
  );
}

/** One summary notification when an administrator hands leads to a colleague. */
export function notifyLeadAssignment(
  db: DB,
  project: { id: number; name: string },
  leadId: number,
  count: number,
  assigneeId: number,
  actorName: string,
) {
  if (count <= 0) return;
  notifyLead(
    db,
    project.id,
    leadId,
    'assignment',
    `${actorName} assigned you ${count} ${count === 1 ? 'lead' : 'leads'} in ${project.name}.`,
    assigneeId,
  );
}

export function installWorkspace(
  app: Express,
  db: DB,
  getProject: (db: DB, id: number, user: User) => Project,
) {
  const scope = (projectId: unknown, leadId: unknown, user: User) => {
    const project = getProject(db, positiveId(projectId), user);
    const id = positiveId(leadId);
    const lead = draftLead(db, project.id, id);
    return { project, id, lead };
  };
  app.put('/api/projects/:projectId/leads/:leadId/email/draft', (req, res) => {
    const { project, id, lead } = scope(req.params.projectId, req.params.leadId, req.user);
    assertStageOpen(db, project.id, id);
    const { revision, ...document } = draftSchema.parse(req.body);
    messageRecipients(db, lead, document);
    const tpl = approvedTemplate(db, project.id, req.user, document);
    if (tpl) document.template_revision = tpl.revision;
    // A draft is stored in the same allowlisted form it will be sent in.
    if (document.html !== undefined)
      document.html = sanitizeEmailHtml(document.html, { projectId: project.id });
    db.transaction(() => {
      const current = savedDraft(db, project.id, id, req.user.id);
      if (revision !== current.revision)
        throw new HttpError(
          409,
          'This draft changed in another tab. Reload the saved draft before making more changes. Your current text has been kept in this editor.',
        );
      const flags = generatedFlags(db, project.id, id, req.user.id, document);
      const ai = Boolean(flags || current.ai_unapproved || current.ai_approved_at);
      const keep = Boolean(
        current.ai_approved_at &&
        current.document &&
        snapshot(current.document) === snapshot(document),
      );
      db.prepare(
        `INSERT INTO email_drafts (project_id,lead_id,account_id,revision,document_json,updated_at,ai_unapproved,voice_flags_json,machine_written) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project_id,lead_id,account_id) DO UPDATE SET revision=excluded.revision,document_json=excluded.document_json,updated_at=excluded.updated_at,
        voice_flags_json=excluded.voice_flags_json,ai_unapproved=excluded.ai_unapproved,machine_written=excluded.machine_written,
        ai_approved_at=CASE WHEN ? THEN ai_approved_at END,approval_hash=CASE WHEN ? THEN approval_hash END`,
      ).run(
        project.id,
        id,
        req.user.id,
        revision + 1,
        JSON.stringify(document),
        now(),
        Number(ai && !keep),
        JSON.stringify(flags ?? current.voice_flags ?? {}),
        Number(!!flags && uneditedGeneration(db, project.id, id, req.user.id, document)),
        Number(keep),
        Number(keep),
      );
    })();
    res.json(savedDraft(db, project.id, id, req.user.id));
  });
  // The notification feed (lead and project updates, grouped) lives in server/notifications.ts.
}
