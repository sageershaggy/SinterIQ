import { mailboxDesign } from './signature';
import { canViewTemplate, visibleRevision } from './template-access';
import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { redactContact } from './contact-privacy';
import { currentStage } from './stages';
import { dnaFieldLabels } from './dna-fields';
import { applyMerge, blocksSchema, mergeContext, mergeFields } from './email-blocks';
import { renderHtmlEmail } from './email-html';
import { imageLoader } from './email-files';
import {
  countImagesInNodes,
  countWords,
  firstEmailProblems,
  isFirstEmail,
  unfilledPlaceholders,
  unfilledPlaceholdersInNodes,
} from './first-email-guards';
import { starterTemplates, templateCategories } from './email-templates';
import { HttpError, positiveId, requiredText, text } from './validation';
import {
  blocksToHtml,
  emailText,
  fileIds,
  hasContent,
  maxEmailHtml,
  parseEmailHtml,
  sanitizeEmailHtml,
  serializeEmailHtml,
} from '../shared/email-html';
import {
  categoryToPurpose,
  purposeToCategory,
  SNIPPET_SHORTCUT_RE,
  templateAvailabilities,
  templatePurposes,
  templateStatuses,
  type EmailSnippet,
  type LibraryTemplate,
  type TemplateAvailability,
  type TemplatePreviewResult,
  type TemplatePurpose,
  type TemplateRevision,
  type TemplateStatus,
} from '../shared/template-library';
import type { EmailBlock, Lead, Project, TemplateCategory, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;
type GetLead = (db: DB, project: Project, id: number) => Lead;

const templateInputSchema = z
  .object({
    name: requiredText(100),
    brand_id: z.number().int().positive().nullable().optional().default(null),
    purpose: z.enum(templatePurposes).optional(),
    category: z.enum(['outreach', 'follow_up', 'meeting', 'transactional']).optional(),
    service: text(120).optional().default(''),
    /** Left out by a page opened before prompts existed, so an edit there keeps the saved one. */
    ai_prompt: text(1000).optional(),
    description: text(300).optional().default(''),
    subject: requiredText(200),
    preview_text: text(200).optional().default(''),
    html: z.string().max(maxEmailHtml).optional(),
    blocks: blocksSchema.optional(),
    availability: z.enum(templateAvailabilities).optional().default('project'),
  })
  .strict()
  .refine(
    (t) => Boolean(t.blocks?.length) || Boolean(t.html && hasContent(t.html)),
    'Write the template before saving it.',
  );

const snippetInputSchema = z
  .object({
    shortcut: z
      .string()
      .transform((s) => s.trim().toLowerCase().replace(/^\/+/, ''))
      .refine((s) => SNIPPET_SHORTCUT_RE.test(s), {
        message: 'Shortcut must be 1–40 lowercase letters, numbers, hyphens or underscores.',
      }),
    title: requiredText(100),
    body: requiredText(2000),
    availability: z.enum(templateAvailabilities).optional().default('project'),
  })
  .strict();

interface RawTemplateRow {
  id: number;
  project_id: number;
  name: string;
  category: string;
  description: string;
  subject: string;
  preview_text: string;
  blocks_json: string;
  html: string;
  brand_id: number | null;
  brand_name: string | null;
  purpose: string;
  service: string;
  ai_prompt: string;
  owner_id: number | null;
  owner_name: string | null;
  status: string;
  revision: number;
  availability: string;
  approved_by: string;
  approved_at: string | null;
  retired_by: string;
  retired_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const TEMPLATE_SELECT = `
  SELECT t.*,
         COALESCE(b.name, '') AS brand_name,
         COALESCE(a.name, t.created_by) AS owner_name
  FROM project_email_templates t
  LEFT JOIN brands b ON b.id = t.brand_id
  LEFT JOIN accounts a ON a.id = t.owner_id
`;

function parseBlocks(raw: string | null | undefined): EmailBlock[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as EmailBlock[]) : [];
  } catch {
    return [];
  }
}

function findTemplateUnfilledText(
  projectId: number,
  input: { subject: string; preview_text: string; html: string },
): string | null {
  const opts = { allowMergeTags: true };
  for (const p of unfilledPlaceholders(input.subject || '', opts)) return p;
  if (input.preview_text) {
    for (const p of unfilledPlaceholders(input.preview_text, opts)) return p;
  }
  const nodes = parseEmailHtml(input.html || '', { projectId });
  if (nodes.length) {
    for (const p of unfilledPlaceholdersInNodes(nodes, opts)) return p;
  }
  return null;
}

function evaluateFirstEmailGuard(
  project: Project,
  subject: string,
  html: string,
  previewText = '',
) {
  const nodes = parseEmailHtml(html, { projectId: project.id });
  const plain = emailText(nodes);
  const problems = firstEmailProblems(
    {
      subject,
      previewText,
      text: plain,
      html: serializeEmailHtml(nodes),
      attachments: 0,
      inline_images: countImagesInNodes(nodes),
      designed: false,
    },
    { allowMergeTags: true, rules: project },
  );
  return {
    first_email_problems: problems,
    first_email_blocked: problems.some((p) => p.severity === 'error'),
  };
}

function serializeTemplate(row: RawTemplateRow, project: Project): LibraryTemplate {
  const blocks = parseBlocks(row.blocks_json);
  const html = row.html || (blocks.length ? blocksToHtml(blocks) : '');
  const purpose = (templatePurposes as readonly string[]).includes(row.purpose)
    ? (row.purpose as TemplatePurpose)
    : categoryToPurpose(row.category);
  const status = (templateStatuses as readonly string[]).includes(row.status)
    ? (row.status as TemplateStatus)
    : 'DRAFT';
  const availability: TemplateAvailability = row.availability === 'me' ? 'me' : 'project';
  const guard = evaluateFirstEmailGuard(project, row.subject, html, row.preview_text ?? '');

  return {
    id: row.id,
    project_id: row.project_id,
    name: row.name,
    category: (row.category || purposeToCategory(purpose)) as TemplateCategory,
    purpose,
    brand_id: row.brand_id ?? null,
    brand_name: row.brand_name ?? '',
    service: row.service ?? '',
    ai_prompt: row.ai_prompt ?? '',
    description: row.description ?? '',
    subject: row.subject,
    preview_text: row.preview_text ?? '',
    html,
    blocks,
    owner_id: row.owner_id ?? null,
    owner_name: row.owner_name ?? row.created_by,
    status,
    revision: row.revision || 1,
    availability,
    approved_by: row.approved_by ?? '',
    approved_at: row.approved_at ?? null,
    retired_by: row.retired_by ?? '',
    retired_at: row.retired_at ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
    ...guard,
  };
}

function assertBrandExists(db: DB, brandId: number | null) {
  if (brandId === null) return;
  const row = db
    .prepare('SELECT id FROM brands WHERE id=? AND archived_at IS NULL')
    .get(brandId) as { id: number } | undefined;
  if (!row) throw new HttpError(400, 'Choose an active brand.');
}

function assertTemplateImages(db: DB, projectId: number, html: string) {
  const images = fileIds(parseEmailHtml(html, { projectId }), projectId);
  if (!images.length) return;
  const found = (
    db
      .prepare(
        `SELECT COUNT(*) n FROM email_files WHERE project_id=? AND id IN (${images.map(() => '?').join(',')})`,
      )
      .get(projectId, ...images) as { n: number }
  ).n;
  if (found !== images.length) {
    throw new HttpError(400, 'An image in this template is no longer available. Add it again.');
  }
}

export function installTemplateLibrary(
  app: Express,
  deps: {
    db: DB;
    getProject: GetProject;
    getLead: GetLead;
  },
) {
  const { db, getProject, getLead } = deps;

  function readTemplate(project: Project, templateId: number): LibraryTemplate {
    const row = db
      .prepare(`${TEMPLATE_SELECT} WHERE t.project_id=? AND t.id=?`)
      .get(project.id, templateId) as RawTemplateRow | undefined;
    if (!row) throw new HttpError(404, 'Template not found in this project.');
    return serializeTemplate(row, project);
  }

  // GET /api/projects/:projectId/templates
  app.get(
    ['/api/projects/:projectId/templates', '/api/projects/:projectId/email/templates'],
    (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const legacy = req.path.endsWith('/email/templates');
      const forComposer =
        (legacy && req.user.role !== 'admin') ||
        req.query.composer === '1' ||
        req.query.composer === 'true';
      const purposeFilter = typeof req.query.purpose === 'string' ? req.query.purpose.trim() : '';
      const statusFilter =
        typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
      const brandFilter = req.query.brand_id ? positiveId(req.query.brand_id) : null;

      const rows = db
        .prepare(
          `${TEMPLATE_SELECT} WHERE t.project_id=? ORDER BY t.updated_at DESC, t.id DESC LIMIT 200`,
        )
        .all(project.id) as RawTemplateRow[];

      let templates = rows
        .map((row) => serializeTemplate(row, project))
        .filter((t) => canViewTemplate(t, req.user, forComposer));

      if (purposeFilter && (templatePurposes as readonly string[]).includes(purposeFilter)) {
        templates = templates.filter((t) => t.purpose === purposeFilter);
      }
      if (statusFilter && (templateStatuses as readonly string[]).includes(statusFilter)) {
        templates = templates.filter((t) => t.status === statusFilter);
      }
      if (brandFilter !== null) {
        templates = templates.filter((t) => t.brand_id === null || t.brand_id === brandFilter);
      }

      const starters = starterTemplates.map((s) => ({
        ...s,
        ...evaluateFirstEmailGuard(project, s.subject, s.html),
      }));

      const questions = dnaFieldLabels(db, project.id);
      if (legacy) {
        res.json({
          templates: [
            ...templates.map((t) => ({ ...t, id: 'project-' + t.id, custom: true })),
            ...starters,
          ],
          categories: templateCategories,
          merge_fields: [...mergeFields, ...Object.keys(questions)],
          dna_questions: questions,
        });
        return;
      }
      res.json({
        templates,
        starters,
        merge_fields: [...mergeFields, ...Object.keys(questions)],
        dna_questions: questions,
      });
    },
  );

  // GET /api/projects/:projectId/templates/:id
  app.get('/api/projects/:projectId/templates/:id', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const tpl = readTemplate(project, positiveId(req.params.id));
    if (!canViewTemplate(tpl, req.user, req.user.role === 'sales')) {
      throw new HttpError(404, 'Template not found in this project.');
    }
    res.json(tpl);
  });

  // GET /api/projects/:projectId/templates/:id/revisions
  app.get('/api/projects/:projectId/templates/:id/revisions', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const tpl = readTemplate(project, positiveId(req.params.id));
    if (!canViewTemplate(tpl, req.user, req.user.role === 'sales')) {
      throw new HttpError(404, 'Template not found in this project.');
    }
    const rows = db
      .prepare(
        `SELECT r.id, r.project_id, r.template_id, r.revision, r.name, r.brand_id,
                COALESCE(b.name, '') AS brand_name, r.purpose, r.service, r.ai_prompt, r.subject,
                r.preview_text, r.html, r.status, r.availability,
                r.saved_by_id, r.saved_by, r.saved_at
         FROM email_template_revisions r
         LEFT JOIN brands b ON b.id = r.brand_id
         WHERE r.project_id=? AND r.template_id=?
         ORDER BY r.revision DESC`,
      )
      .all(project.id, tpl.id) as TemplateRevision[];
    res.json({
      template_id: tpl.id,
      revisions: rows.filter((r) => visibleRevision(tpl, r, req.user)),
    });
  });

  // GET /api/projects/:projectId/templates/:id/preview?lead_id=123&revision=1
  app.get('/api/projects/:projectId/templates/:id/preview', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const tpl = readTemplate(project, positiveId(req.params.id));
    if (!canViewTemplate(tpl, req.user, req.user.role === 'sales')) {
      throw new HttpError(404, 'Template not found in this project.');
    }
    const leadId = positiveId(req.query.lead_id);
    const lead = getLead(db, project, leadId);
    const requestedRev = req.query.revision ? positiveId(req.query.revision) : null;

    let subjectSource = tpl.subject;
    let htmlSource = tpl.html;
    let previewTextSource = tpl.preview_text;
    let usedRevision = tpl.revision;

    if (requestedRev !== null) {
      const revRow = db
        .prepare(
          'SELECT revision, availability,status, subject, preview_text, html, blocks_json FROM email_template_revisions WHERE project_id=? AND template_id=? AND revision=?',
        )
        .get(project.id, tpl.id, requestedRev) as
        | {
            revision: number;
            availability: string;
            status: string;
            subject: string;
            preview_text: string;
            html: string;
            blocks_json: string;
          }
        | undefined;
      if (!revRow || !visibleRevision(tpl, revRow, req.user))
        throw new HttpError(404, 'Template revision not found.');
      subjectSource = revRow.subject;
      previewTextSource = revRow.preview_text;
      htmlSource = revRow.html || blocksToHtml(parseBlocks(revRow.blocks_json));
      usedRevision = revRow.revision;
    }

    const stage = currentStage(db, project.id, lead.id);
    const safeLead = redactContact(lead, stage);
    const contactLocked = safeLead.contact_locked;

    const mbRow = db
      .prepare(
        'SELECT id,from_name, from_email, signature FROM mailboxes WHERE project_id=? AND active=1 ORDER BY id LIMIT 1',
      )
      .get(project.id) as
      { id: number; from_name: string; from_email: string; signature: string } | undefined;
    const senderName = (mbRow?.from_name || '').trim() || req.user.name;
    const ctx = mergeContext(db, safeLead, senderName);
    const mergedSubject = applyMerge(subjectSource, ctx);
    const mergedPreview = previewTextSource
      ? applyMerge(previewTextSource, ctx)
      : { merged: '', missing: [] as string[] };
    const rendered = renderHtmlEmail(htmlSource, {
      projectId: project.id,
      context: ctx,
      fromName: senderName,
      fromEmail: (mbRow?.from_email || '').trim() || 'not-configured@example.invalid',
      signature: mbRow?.signature || '',
      signatureDesign: mbRow ? mailboxDesign(db, project.id, mbRow.id) : null,
      previewText: previewTextSource,
      images: 'data',
      loadImages: imageLoader(db, project.id),
    });

    const bodyText = emailText(rendered.nodes);
    const bodyHtml = serializeEmailHtml(rendered.nodes);
    const firstEmail = isFirstEmail(db, project.id, lead.id);
    const firstProblems = firstEmailProblems({
      subject: mergedSubject.merged,
      previewText: mergedPreview.merged,
      text: bodyText,
      html: bodyHtml,
      attachments: 0,
      inline_images: countImagesInNodes(rendered.nodes),
      designed: false,
    }, { rules: project });

    const result: TemplatePreviewResult = {
      template_id: tpl.id,
      revision: usedRevision,
      lead_id: lead.id,
      lead_name: lead.name,
      subject: mergedSubject.merged,
      html: rendered.html,
      text: bodyText,
      missing_merge_fields: [
        ...new Set([
          ...mergedSubject.missing,
          ...mergedPreview.missing,
          ...rendered.missingMergeFields,
        ]),
      ],
      word_count: countWords(bodyText),
      is_first_email: firstEmail,
      first_email_blocked: firstProblems.some((p) => p.severity === 'error'),
      first_email_problems: firstProblems,
      contact_locked: contactLocked,
    };
    res.json(result);
  });

  // POST /api/projects/:projectId/templates
  app.post(
    ['/api/projects/:projectId/templates', '/api/projects/:projectId/email/templates'],
    (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const input = templateInputSchema.parse(req.body ?? {});
      assertBrandExists(db, input.brand_id);

      const html =
        input.html !== undefined
          ? sanitizeEmailHtml(input.html, { projectId: project.id })
          : blocksToHtml(input.blocks || []);
      assertTemplateImages(db, project.id, html);

      const count = (
        db
          .prepare('SELECT COUNT(*) total FROM project_email_templates WHERE project_id=?')
          .get(project.id) as { total: number }
      ).total;
      if (count >= 200) {
        throw new HttpError(409, 'This project already has 200 saved templates.');
      }

      const purpose: TemplatePurpose =
        input.purpose ?? categoryToPurpose(input.category ?? 'outreach');
      const category: TemplateCategory = input.category ?? purposeToCategory(purpose);
      const blocks = input.blocks || [];
      const stamp = now();

      const created = db.transaction(() => {
        const id = Number(
          db
            .prepare(
              `INSERT INTO project_email_templates
              (project_id, name, category, description, subject, preview_text, blocks_json, html,
               brand_id, purpose, service, owner_id, status, revision, availability,
               created_by, created_at, updated_at, ai_prompt)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'DRAFT',1,?,?,?,?,?)`,
            )
            .run(
              project.id,
              input.name,
              category,
              input.description,
              input.subject,
              input.preview_text,
              JSON.stringify(blocks),
              html,
              input.brand_id,
              purpose,
              input.service,
              req.user.id,
              input.availability,
              req.user.name,
              stamp,
              stamp,
              input.ai_prompt ?? '',
            ).lastInsertRowid,
        );
        db.prepare(
          `INSERT INTO email_template_revisions
          (project_id, template_id, revision, name, brand_id, purpose, service, subject,
           preview_text, html, blocks_json, status, availability, saved_by_id, saved_by, saved_at, ai_prompt)
         VALUES (?,?,1,?,?,?,?,?,?,?,?,'DRAFT',?,?,?,?,?)`,
        ).run(
          project.id,
          id,
          input.name,
          input.brand_id,
          purpose,
          input.service,
          input.subject,
          input.preview_text,
          html,
          JSON.stringify(blocks),
          input.availability,
          req.user.id,
          req.user.name,
          stamp,
          input.ai_prompt ?? '',
        );
        audit(db, project.id, req.user.name, 'email.template_created', input.name);
        return readTemplate(project, id);
      })();

      res
        .status(201)
        .json(
          req.path.endsWith('/email/templates')
            ? { ...created, id: 'project-' + created.id, custom: true }
            : created,
        );
    },
  );

  // PUT /api/projects/:projectId/templates/:id
  app.put('/api/projects/:projectId/templates/:id', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const templateId = positiveId(req.params.id);
    const existing = readTemplate(project, templateId);
    if (!canViewTemplate(existing, req.user, false))
      throw new HttpError(404, 'Template not found.');

    if (req.user.role !== 'admin') {
      if (existing.owner_id !== req.user.id || existing.status !== 'DRAFT') {
        throw new HttpError(403, 'Only a Manager can edit approved or other people’s templates.');
      }
    }
    if (existing.status === 'RETIRED') {
      throw new HttpError(409, 'This template is retired. Approve it again before editing.');
    }

    const input = templateInputSchema.parse(req.body ?? {});
    assertBrandExists(db, input.brand_id);

    const html =
      input.html !== undefined
        ? sanitizeEmailHtml(input.html, { projectId: project.id })
        : blocksToHtml(input.blocks || []);
    assertTemplateImages(db, project.id, html);
    if (existing.status === 'APPROVED') {
      const unfilled = findTemplateUnfilledText(project.id, {
        subject: input.subject,
        preview_text: input.preview_text,
        html,
      });
      if (unfilled) {
        throw new HttpError(
          400,
          `Replace unfilled text before saving an approved template: "${unfilled}".`,
        );
      }
    }

    const purpose: TemplatePurpose =
      input.purpose ?? (input.category ? categoryToPurpose(input.category) : existing.purpose);
    const category: TemplateCategory = input.category ?? purposeToCategory(purpose);
    const blocks = input.blocks || [];
    const stamp = now();

    const updated = db.transaction(() => {
      // Saving an Approved template creates a new revision; all old revisions stay readable.
      const nextRevision =
        existing.status === 'APPROVED' ? existing.revision + 1 : existing.revision;
      db.prepare(
        `UPDATE project_email_templates
         SET name=?, category=?, description=?, subject=?, preview_text=?, blocks_json=?, html=?,
             brand_id=?, purpose=?, service=?, revision=?, availability=?, updated_at=?, ai_prompt=?
         WHERE id=? AND project_id=?`,
      ).run(
        input.name,
        category,
        input.description,
        input.subject,
        input.preview_text,
        JSON.stringify(blocks),
        html,
        input.brand_id,
        purpose,
        input.service,
        nextRevision,
        input.availability,
        stamp,
        input.ai_prompt ?? existing.ai_prompt,
        existing.id,
        project.id,
      );

      if (existing.status === 'APPROVED') {
        db.prepare(
          `INSERT INTO email_template_revisions
            (project_id, template_id, revision, name, brand_id, purpose, service, subject,
             preview_text, html, blocks_json, status, availability, saved_by_id, saved_by, saved_at, ai_prompt)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,'APPROVED',?,?,?,?,?)`,
        ).run(
          project.id,
          existing.id,
          nextRevision,
          input.name,
          input.brand_id,
          purpose,
          input.service,
          input.subject,
          input.preview_text,
          html,
          JSON.stringify(blocks),
          input.availability,
          req.user.id,
          req.user.name,
          stamp,
          input.ai_prompt ?? existing.ai_prompt,
        );
      } else {
        db.prepare(
          `UPDATE email_template_revisions
           SET name=?, brand_id=?, purpose=?, service=?, subject=?, preview_text=?, html=?,
               blocks_json=?, availability=?, saved_by_id=?, saved_by=?, saved_at=?, ai_prompt=?
           WHERE project_id=? AND template_id=? AND revision=?`,
        ).run(
          input.name,
          input.brand_id,
          purpose,
          input.service,
          input.subject,
          input.preview_text,
          html,
          JSON.stringify(blocks),
          input.availability,
          req.user.id,
          req.user.name,
          stamp,
          input.ai_prompt ?? existing.ai_prompt,
          project.id,
          existing.id,
          nextRevision,
        );
      }

      audit(
        db,
        project.id,
        req.user.name,
        'email.template_updated',
        `${input.name} (rev ${nextRevision})`,
      );
      return readTemplate(project, existing.id);
    })();

    res.json(updated);
  });

  // POST /api/projects/:projectId/templates/:id/approve (Manager only)
  app.post('/api/projects/:projectId/templates/:id/approve', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const existing = readTemplate(project, positiveId(req.params.id));
    if (!canViewTemplate(existing, req.user, false))
      throw new HttpError(404, 'Template not found.');
    const unfilled = findTemplateUnfilledText(project.id, {
      subject: existing.subject,
      preview_text: existing.preview_text,
      html: existing.html,
    });
    if (unfilled) {
      throw new HttpError(
        400,
        `Replace unfilled text before approving this template: "${unfilled}".`,
      );
    }
    const stamp = now();
    const updated = db.transaction(() => {
      db.prepare(
        `UPDATE project_email_templates
         SET status='APPROVED', approved_by=?, approved_at=?, retired_by='', retired_at=NULL, updated_at=?
         WHERE id=? AND project_id=?`,
      ).run(req.user.name, stamp, stamp, existing.id, project.id);
      db.prepare(
        `UPDATE email_template_revisions SET status='APPROVED'
         WHERE project_id=? AND template_id=? AND revision=?`,
      ).run(project.id, existing.id, existing.revision);
      audit(
        db,
        project.id,
        req.user.name,
        'email.template_approved',
        `${existing.name} (rev ${existing.revision})`,
      );
      return readTemplate(project, existing.id);
    })();
    res.json(updated);
  });

  // POST /api/projects/:projectId/templates/:id/retire (Manager only)
  app.post('/api/projects/:projectId/templates/:id/retire', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const existing = readTemplate(project, positiveId(req.params.id));
    if (!canViewTemplate(existing, req.user, false))
      throw new HttpError(404, 'Template not found.');
    const stamp = now();
    const updated = db.transaction(() => {
      db.prepare(
        `UPDATE project_email_templates
         SET status='RETIRED', retired_by=?, retired_at=?, updated_at=?
         WHERE id=? AND project_id=?`,
      ).run(req.user.name, stamp, stamp, existing.id, project.id);
      audit(db, project.id, req.user.name, 'email.template_retired', existing.name);
      return readTemplate(project, existing.id);
    })();
    res.json(updated);
  });

  // --- Snippets ---

  const SNIPPET_SELECT = `
    SELECT s.*, COALESCE(a.name, s.created_by) AS owner_name
    FROM email_snippets s
    LEFT JOIN accounts a ON a.id = s.owner_id
  `;

  function readSnippet(projectId: number, snippetId: number): EmailSnippet {
    const row = db
      .prepare(`${SNIPPET_SELECT} WHERE s.project_id=? AND s.id=?`)
      .get(projectId, snippetId) as EmailSnippet | undefined;
    if (!row) throw new HttpError(404, 'Snippet not found in this project.');
    return row;
  }

  app.get('/api/projects/:projectId/snippets', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rows =
      req.user.role === 'sales'
        ? (db
            .prepare(
              `${SNIPPET_SELECT} WHERE s.project_id=? AND s.availability='project' ORDER BY s.shortcut ASC, s.id ASC LIMIT 200`,
            )
            .all(project.id) as EmailSnippet[])
        : (db
            .prepare(
              `${SNIPPET_SELECT} WHERE s.project_id=? AND (s.availability='project' OR s.owner_id=?) ORDER BY s.shortcut ASC, s.id ASC LIMIT 200`,
            )
            .all(project.id, req.user.id) as EmailSnippet[]);
    res.json({ snippets: rows });
  });

  app.post('/api/projects/:projectId/snippets', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = snippetInputSchema.parse(req.body ?? {});
    const stamp = now();

    const dup = db
      .prepare(
        `SELECT 1 FROM email_snippets
         WHERE project_id=? AND lower(shortcut)=lower(?) AND (availability='project' OR owner_id=?)`,
      )
      .get(project.id, input.shortcut, req.user.id);
    if (dup) throw new HttpError(409, `A snippet with shortcut /${input.shortcut} already exists.`);

    const id = Number(
      db
        .prepare(
          `INSERT INTO email_snippets
            (project_id, shortcut, title, body, owner_id, availability, created_by, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          project.id,
          input.shortcut,
          input.title,
          input.body,
          req.user.id,
          input.availability,
          req.user.name,
          stamp,
          stamp,
        ).lastInsertRowid,
    );
    audit(db, project.id, req.user.name, 'email.snippet_created', '/' + input.shortcut);
    res.status(201).json(readSnippet(project.id, id));
  });

  app.put('/api/projects/:projectId/snippets/:id', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const existing = readSnippet(project.id, positiveId(req.params.id));
    if (req.user.role !== 'admin' && existing.owner_id !== req.user.id) {
      throw new HttpError(403, 'Only the snippet owner or a Manager can edit this snippet.');
    }
    const input = snippetInputSchema.parse(req.body ?? {});
    const dup = db
      .prepare(
        `SELECT 1 FROM email_snippets
         WHERE project_id=? AND id<>? AND lower(shortcut)=lower(?) AND (availability='project' OR owner_id=?)`,
      )
      .get(project.id, existing.id, input.shortcut, req.user.id);
    if (dup) throw new HttpError(409, `A snippet with shortcut /${input.shortcut} already exists.`);

    db.prepare(
      `UPDATE email_snippets SET shortcut=?, title=?, body=?, availability=?, updated_at=?
       WHERE id=? AND project_id=?`,
    ).run(
      input.shortcut,
      input.title,
      input.body,
      input.availability,
      now(),
      existing.id,
      project.id,
    );
    audit(db, project.id, req.user.name, 'email.snippet_updated', '/' + input.shortcut);
    res.json(readSnippet(project.id, existing.id));
  });

  app.delete('/api/projects/:projectId/snippets/:id', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const existing = readSnippet(project.id, positiveId(req.params.id));
    if (req.user.role !== 'admin' && existing.owner_id !== req.user.id) {
      throw new HttpError(403, 'Only the snippet owner or a Manager can delete this snippet.');
    }
    db.prepare('DELETE FROM email_snippets WHERE id=? AND project_id=?').run(
      existing.id,
      project.id,
    );
    audit(db, project.id, req.user.name, 'email.snippet_deleted', '/' + existing.shortcut);
    res.json({ deleted: true, id: existing.id });
  });
}
