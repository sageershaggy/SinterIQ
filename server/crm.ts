import type { Express } from 'express';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { currentStage, moveStage, stageSql } from './stages';
import { HttpError, positiveId, requiredText, text } from './validation';
import type { LeadComment, LeadCrm } from '../shared/crm';
import { stages, type StageChange } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';
import { withoutContacts } from './company-activity';
import { seesHiddenContacts, stageOpen } from './contact-privacy';

type GetProject = (db: DB, id: number, user: User) => Project;

/** Alias of `stageSql` (server/stages.ts), kept for one release. */
export const pipelineStatusSql = stageSql;

/**
 * The stage and comments of one company as the given viewer sees it. The lead detail spreads this
 * in, so the stage control, the comments and the lead's activity all read the same rows.
 * `pipeline_status` and `pipeline_changes` stay for one release as aliases of `stage` and
 * `stage_changes`.
 */
export function leadCrm(db: DB, projectId: number, leadId: number, viewer: User): LeadCrm {
  const changes = db
    .prepare(
      'SELECT id,from_status,to_status,created_by,created_at,cause,reason FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 100',
    )
    .all(projectId, leadId) as StageChange[];
  const comments = (
    db
      .prepare(
        'SELECT id,lead_id,author_id,author,body,created_at,updated_at FROM lead_comments WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 200',
      )
      .all(projectId, leadId) as Array<
      Omit<LeadComment, 'can_edit' | 'can_delete'> & { author_id: number }
    >
  ).map(({ author_id, ...comment }) => ({
    ...comment,
    can_edit: author_id === viewer.id,
    can_delete: author_id === viewer.id || viewer.role === 'admin',
  }));
  const stage = currentStage(db, projectId, leadId);
  return {
    stage,
    stage_changes: changes,
    pipeline_status: stage,
    pipeline_changes: changes,
    comments,
  };
}

const statusSchema = z
  .object({
    status: z.enum(stages),
    /** The stage the person was looking at, so two people cannot silently overwrite each other. */
    from: z.enum(stages),
    /** Optional reason, e.g. when moving a company back. */
    reason: text(200).optional().default(''),
  })
  .strict();
const commentSchema = z.object({ body: requiredText(4000) }).strict();

/**
 * Stage moves and comments. Both are bookkeeping: neither route writes the leads row, so the
 * qualification, fit score, decision, review and revision stay exactly as they were. Project
 * membership is checked on every route (404 otherwise), and a lead or comment is only ever found
 * through its project.
 */
export function installCrm(app: Express, db: DB, getProject: GetProject) {
  function scope(projectId: unknown, leadId: unknown, user: User) {
    const project = getProject(db, positiveId(projectId), user);
    const lead = db
      .prepare('SELECT id,name FROM leads WHERE id=? AND project_id=?')
      .get(positiveId(leadId), project.id) as { id: number; name: string } | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');
    return { project, lead };
  }
  function comment(projectId: number, leadId: number, id: unknown) {
    const row = db
      .prepare(
        'SELECT id,author_id,author FROM lead_comments WHERE id=? AND project_id=? AND lead_id=?',
      )
      .get(positiveId(id), projectId, leadId) as
      { id: number; author_id: number; author: string } | undefined;
    if (!row) throw new HttpError(404, 'Comment not found.');
    return row;
  }
  /** A comment may hold an address, so it follows the same rule as the company's own contacts. */
  function crmFor(req: Parameters<typeof seesHiddenContacts>[0] & { user: User }, projectId: number, leadId: number) {
    const crm = leadCrm(db, projectId, leadId, req.user);
    if (seesHiddenContacts(req) || stageOpen(currentStage(db, projectId, leadId))) return crm;
    return withoutContacts(db, db.prepare('SELECT * FROM leads WHERE id=?').get(leadId) as Lead, crm);
  }
  app.get('/api/projects/:projectId/leads/:leadId/crm', (req, res) => {
    const { project, lead } = scope(req.params.projectId, req.params.leadId, req.user);
    res.json(crmFor(req, project.id, lead.id));
  });
  app.put('/api/projects/:projectId/leads/:leadId/pipeline-status', (req, res) => {
    const { project, lead } = scope(req.params.projectId, req.params.leadId, req.user);
    const input = statusSchema.parse(req.body);
    db.transaction(() => {
      moveStage(db, {
        projectId: project.id,
        leadId: lead.id,
        to: input.status,
        from: input.from,
        reason: input.reason,
        user: req.user,
      });
    })();
    res.json(crmFor(req, project.id, lead.id));
  });
  function addComment(projectId: number, leadId: number, user: User, body: unknown) {
    const { project, lead } = scope(projectId, leadId, user);
    const input = commentSchema.parse(body);
    db.prepare(
      'INSERT INTO lead_comments (project_id,lead_id,author_id,author,body,created_at) VALUES (?,?,?,?,?,?)',
    ).run(project.id, lead.id, user.id, user.name, input.body, now());
    // The comment itself stays out of the audit log: deleting a comment must really remove it.
    audit(db, project.id, user.name, 'lead.comment_added', lead.name);
    return { project, lead };
  }
  app.post('/api/projects/:projectId/leads/:leadId/comments', (req, res) => {
    const { project, lead } = addComment(
      positiveId(req.params.projectId),
      positiveId(req.params.leadId),
      req.user,
      req.body,
    );
    res.status(201).json(crmFor(req, project.id, lead.id));
  });
  app.put('/api/projects/:projectId/leads/:leadId/comments/:commentId', (req, res) => {
    const { project, lead } = scope(req.params.projectId, req.params.leadId, req.user);
    const found = comment(project.id, lead.id, req.params.commentId);
    // Nobody edits another person's words, administrators included; they may only remove them.
    if (found.author_id !== req.user.id)
      throw new HttpError(403, 'Only the author can edit a comment.');
    const input = commentSchema.parse(req.body);
    db.prepare('UPDATE lead_comments SET body=?,updated_at=? WHERE id=? AND project_id=?').run(
      input.body,
      now(),
      found.id,
      project.id,
    );
    audit(db, project.id, req.user.name, 'lead.comment_edited', lead.name);
    res.json(crmFor(req, project.id, lead.id));
  });
  app.delete('/api/projects/:projectId/leads/:leadId/comments/:commentId', (req, res) => {
    const { project, lead } = scope(req.params.projectId, req.params.leadId, req.user);
    const found = comment(project.id, lead.id, req.params.commentId);
    const own = found.author_id === req.user.id;
    if (!own && req.user.role !== 'admin')
      throw new HttpError(403, 'Only the author or an administrator can delete a comment.');
    db.prepare('DELETE FROM lead_comments WHERE id=? AND project_id=?').run(found.id, project.id);
    audit(
      db,
      project.id,
      req.user.name,
      'lead.comment_deleted',
      lead.name + (own ? '' : ' (a comment by ' + found.author + ')'),
    );
    res.json(crmFor(req, project.id, lead.id));
  });
  return { addComment };
}
