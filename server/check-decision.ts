import { companyCheckedSql } from './company-check';
import { checkProgress } from './check-progress';
import { fitVerdict, qualifiedFloor } from '../shared/types';
import { dispatchContext, withDispatch } from './ai-dispatch';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { requireQualificationBudget, runSingleCheck } from './qualification-limits';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { canRunDna, type LeadDnaExecutionResult } from './dna';
import { currentStage, markNotAFit, markQualified, moveStage } from './stages';
import { HttpError, positiveId, text } from './validation';
import { notifyLead } from './workspace';
import {
  defaultQualifyThreshold,
  meetsThreshold,
  notFitReasons,
  type NotAFitItem,
  type QualificationSettings,
} from '../shared/qualify';
import { stageLabels, stages, type Stage } from '../shared/stages';
import type { Lead, LeadStatus, Project, Qualification, User } from '../shared/types';

export function runRecommendation(db: DB, projectId: number, leadId: number, runId: number) {
  const row = db
    .prepare(
      "SELECT json_extract(result_json,'$.decision') decision, json_extract(result_json,'$.score') score FROM qualification_runs WHERE project_id=? AND lead_id=? AND id=?",
    )
    .get(projectId, leadId, runId) as Pick<Qualification, 'decision' | 'score'> | undefined;
  if (!row) throw new HttpError(409, 'Refresh this company before deciding.');
  return fitVerdict(row.decision, row.score);
}
const THRESHOLD_KEY = 'qualify_threshold';

/** Reads the workspace qualifying score threshold (1..100, default 70 when absent). */
export function getQualifyThreshold(db: DB): number {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(THRESHOLD_KEY) as
    { value: string } | undefined;
  if (!row) return defaultQualifyThreshold;
  const parsed = Number(row.value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100
    ? parsed
    : defaultQualifyThreshold;
}

const thresholdSchema = z
  .object({
    qualify_threshold: z.number().int().min(1).max(100),
  })
  .strict();

const checkDecisionSchema = z
  .object({
    decision: z.enum(['QUALIFIED', 'NOT_A_FIT', 'NEEDS_REVIEW']),
    run_id: z.number().int().positive().optional(),
    from_stage: z.enum(stages),
    reason: z.enum(notFitReasons).optional(),
    reason_text: text(300).optional(),
  })
  .strict();

const qualifyManySchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(500),
  })
  .strict();

const notAFitQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
});

const reopenSchema = z
  .object({
    from_stage: z.literal('NOT_A_FIT'),
  })
  .strict();

function isRunStale(
  project: { active_version: number | null; revision: number; trained_revision: number | null },
  lead: {
    latest_run_id: number | null;
    training_version: number | null;
    qualified_revision: number | null;
    revision: number;
  },
): boolean {
  return Boolean(
    lead.latest_run_id &&
    (project.active_version === null ||
      lead.training_version !== project.active_version ||
      lead.qualified_revision !== lead.revision ||
      project.revision !== project.trained_revision),
  );
}

/**
 * Step 3 check-and-qualify routes:
 * - Workspace qualifying score threshold (GET any signed-in account, PUT Manager only).
 * - Single-company check decision (QUALIFIED / NOT_A_FIT) for the owning BDA or a Manager.
 * - Bulk qualify-many (ASSIGNED, current check, score >= threshold, own leads for BDA).
 * - Manager weekly Not a fit list and Reopen.
 *
 * Sales is blocked on every project-scoped route by `salesGuard` (server/roles.ts) before these
 * handlers run.
 */
export function installCheckDecision(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    getLead: (db: DB, project: Project, id: number) => Lead;
    runLeadDna?: (
      project: Project,
      lead: Lead,
      user: Pick<User, 'id' | 'name' | 'role'>,
      forQualification: boolean,
    ) => Promise<LeadDnaExecutionResult>;
    qualifyLead?: (
      project: Project,
      leadId: number,
      actor: string,
      crawl: LeadDnaExecutionResult['crawl'],
    ) => Promise<{ run_id: number; result: Qualification }>;
    limit?: RequestHandler;
  },
) {
  const { db, getProject, getLead } = deps;

  // Step 3 "Check the company": runs Company DNA (collectSources + runDna) FIRST, then
  // qualification reading the stored pages (reusing pages younger than 7 days with no second fetch).
  if (deps.runLeadDna && deps.qualifyLead) {
    const checkMiddleware: RequestHandler[] = deps.limit ? [deps.limit] : [];
    app.post(
      '/api/projects/:projectId/leads/:leadId/check',
      ...checkMiddleware,
      async (req, res) => {
        const project = getProject(db, positiveId(req.params.projectId), req.user);
        const lead = getLead(db, project, positiveId(req.params.leadId));
        if (!canRunDna(req.user, lead)) {
          throw new HttpError(
            403,
            'Only the person who owns this company, or a Manager, can check it.',
          );
        }
        if (!project.active_version || project.revision !== project.trained_revision) {
          throw new HttpError(409, 'Publish the current project training before qualifying leads.');
        }
        requireQualificationBudget(db, project.id);
        const result = await checkProgress(db).during(lead.id, true, () => runSingleCheck(db, req.user.id, () =>
          withDispatch(dispatchContext(db, project.id, 'qualification'), async () => {
            const { crawl, ...dna } = await deps.runLeadDna!(project, lead, req.user, true);
            const qualified = await deps.qualifyLead!(project, lead.id, req.user.name, crawl);
            return { ...qualified, dna };
          }),
        ));
        res.json(result);
      },
    );
  }

  app.get('/api/settings/qualification', (_req, res) => {
    const body: QualificationSettings = { qualify_threshold: getQualifyThreshold(db) };
    res.json(body);
  });

  app.put('/api/settings/qualification', adminOnly, (req, res) => {
    const input = thresholdSchema.parse(req.body);
    db.transaction(() => {
      db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(THRESHOLD_KEY, String(input.qualify_threshold));
      audit(
        db,
        null,
        req.user.name,
        'settings.updated',
        'Qualifying score set to ' + input.qualify_threshold + '.',
      );
    })();
    const body: QualificationSettings = { qualify_threshold: input.qualify_threshold };
    res.json(body);
  });

  app.post('/api/projects/:projectId/leads/qualify-many', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = qualifyManySchema.parse(req.body);
    const ids = [...new Set(input.ids)];
    const result = db.transaction(() => {
      const freshProject = db
        .prepare('SELECT active_version,revision,trained_revision FROM projects WHERE id=?')
        .get(project.id) as
        | { active_version: number | null; revision: number; trained_revision: number | null }
        | undefined;
      if (!freshProject) throw new HttpError(404, 'Project not found.');
      const rows = db
        .prepare(
          `SELECT id,name,score,assigned_to,latest_run_id,training_version,qualified_revision,revision,${companyCheckedSql} checked FROM leads l WHERE project_id=? AND archived_at IS NULL AND outreach_hold IS NULL AND id IN (` +
            ids.map(() => '?').join(',') +
            ')',
        )
        .all(project.id, ...ids) as Array<{
        id: number;
        name: string;
        checked: number;
        score: number | null;
        assigned_to: number | null;
        latest_run_id: number | null;
        training_version: number | null;
        qualified_revision: number | null;
        revision: number;
      }>;
      if (!rows.length) throw new HttpError(404, 'No matching leads in this project.');

      const threshold = Math.max(qualifiedFloor, getQualifyThreshold(db));
      const eligible = rows.filter((row) => {
        if (!row.checked) return false;
        if (req.user.role !== 'admin' && row.assigned_to !== req.user.id) return false;
        if (currentStage(db, project.id, row.id) !== 'ASSIGNED') return false;
        if (row.latest_run_id === null || isRunStale(freshProject, row)) return false;
        return (
          meetsThreshold(row.score, threshold) &&
          runRecommendation(db, project.id, row.id, row.latest_run_id) === 'QUALIFIED'
        );
      });
      if (!eligible.length) {
        throw new HttpError(
          409,
          'None of these is checked with a score of ' + threshold + ' or more.',
        );
      }

      const stamp = now();
      const update = db.prepare(
        "UPDATE leads SET status='QUALIFIED',reviewed=1,updated_at=? WHERE id=? AND project_id=?",
      );
      for (const row of eligible) {
        update.run(stamp, row.id, project.id);
        markQualified(db, { projectId: project.id, leadId: row.id, user: req.user });
        if (
          req.user.role === 'admin' &&
          row.assigned_to !== null &&
          row.assigned_to !== req.user.id
        ) {
          notifyLead(
            db,
            project.id,
            row.id,
            'qualification',
            req.user.name + ' marked ' + row.name + ' qualified.',
            row.assigned_to,
          );
        }
      }
      audit(
        db,
        project.id,
        req.user.name,
        'lead.checked',
        eligible.length === 1
          ? eligible[0].name +
              ': Qualified (score ' +
              (eligible[0].score ?? 0) +
              ', threshold ' +
              threshold +
              ')'
          : eligible.length + ' companies marked qualified (threshold ' + threshold + ').',
      );
      return { qualified: eligible.length, skipped: ids.length - eligible.length };
    })();
    res.json(result);
  });

  app.post('/api/projects/:projectId/leads/:leadId/check-decision', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const initial = db
      .prepare('SELECT id,assigned_to FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number; assigned_to: number | null } | undefined;
    if (!initial) throw new HttpError(404, 'Lead not found in this project.');
    if (req.user.role !== 'admin' && initial.assigned_to !== req.user.id) {
      throw new HttpError(403, 'Only the person who has this company, or a Manager, can decide.');
    }

    decideCompany(project, req.user, leadId, req.body);
    res.json(getLead(db, project, leadId));
  });

  function decideCompany(project: Project, user: User, leadId: number, body: unknown) {
    if (user.role === 'sales') throw new HttpError(403, 'You cannot make this change.');
    const input = checkDecisionSchema.parse(body);
    if (input.decision === 'NOT_A_FIT') {
      if (!input.reason) {
        throw new HttpError(400, 'Choose why this company is not a fit.');
      }
      if (input.reason === 'Other' && !input.reason_text) {
        throw new HttpError(400, 'Say why this company is not a fit.');
      }
    }

    db.transaction(() => {
      const freshProject = db
        .prepare('SELECT active_version,revision,trained_revision FROM projects WHERE id=?')
        .get(project.id) as
        | { active_version: number | null; revision: number; trained_revision: number | null }
        | undefined;
      const fresh = db
        .prepare(
          'SELECT id,name,status,score,assigned_to,latest_run_id,training_version,qualified_revision,revision,archived_at,outreach_hold FROM leads WHERE id=? AND project_id=?',
        )
        .get(leadId, project.id) as
        | {
            id: number;
            name: string;
            status: string;
            score: number | null;
            assigned_to: number | null;
            latest_run_id: number | null;
            training_version: number | null;
            qualified_revision: number | null;
            revision: number;
            archived_at: string | null;
            outreach_hold: string | null;
          }
        | undefined;
      if (!freshProject || !fresh) throw new HttpError(404, 'Lead not found in this project.');
      if (user.role !== 'admin' && fresh.assigned_to !== user.id) {
        throw new HttpError(403, 'Only the person who has this company, or a Manager, can decide.');
      }
      if (fresh.archived_at) {
        throw new HttpError(409, 'Restore this company from the archive first.');
      }
      if (fresh.outreach_hold)
        throw new HttpError(409, 'Review the outreach hold before recording another decision.');

      const current = currentStage(db, project.id, fresh.id);
      // Rule 1: stale stage guard.
      if (current !== input.from_stage) {
        throw new HttpError(
          409,
          'Someone else changed this company to ' +
            stageLabels[current] +
            '. Refresh before deciding.',
        );
      }

      // Rule 2: allowed source stages.
      if (input.decision === 'QUALIFIED') {
        const allowed = current === 'ASSIGNED' || (current === 'NEW' && user.role === 'admin');
        if (!allowed) {
          throw new HttpError(409, 'This company is already ' + stageLabels[current] + '.');
        }
        // Rule 3: QUALIFIED needs a current check.
        if (fresh.latest_run_id === null || isRunStale(freshProject, fresh)) {
          throw new HttpError(409, 'Check the company first.');
        }
      } else {
        if (current !== 'NEW' && current !== 'ASSIGNED' && current !== 'QUALIFIED') {
          throw new HttpError(409, 'This company is already ' + stageLabels[current] + '.');
        }
      }

      const currentRun =
        fresh.latest_run_id && !isRunStale(freshProject, fresh) ? fresh.latest_run_id : null;
      if (input.run_id !== undefined && input.run_id !== currentRun)
        throw new HttpError(409, 'The check has changed. Refresh before deciding.');
      const choice = input.decision === 'NOT_A_FIT' ? 'NOT_A_TARGET' : input.decision;
      const notes = input.reason_text?.trim() || '';
      const override =
        currentRun && runRecommendation(db, project.id, fresh.id, currentRun) !== choice;
      if (input.decision === 'NEEDS_REVIEW') {
        if (!currentRun || !['NEW', 'ASSIGNED'].includes(current))
          throw new HttpError(409, 'Open a current check before requesting research.');
        if (!notes) throw new HttpError(400, 'Describe what needs checking.');
      }
      if (override && !notes)
        throw new HttpError(400, 'Explain why you disagree with the AI recommendation.');
      const detail = [input.decision === 'NOT_A_FIT' ? input.reason : '', notes]
        .filter(Boolean)
        .join(': ');
      if (currentRun && (input.run_id || detail)) {
        db.prepare(
          'INSERT INTO reviews (run_id,decision,notes,created_by,created_at) VALUES (?,?,?,?,?)',
        ).run(currentRun, choice, detail, user.name, now());
      }
      if (input.decision === 'NEEDS_REVIEW') {
        db.prepare(
          "UPDATE leads SET status='NEEDS_REVIEW',reviewed=1,updated_at=? WHERE id=? AND project_id=?",
        ).run(now(), fresh.id, project.id);
        audit(db, project.id, user.name, 'lead.reviewed', fresh.name + ' needs research');
        if (fresh.assigned_to && fresh.assigned_to !== user.id)
          notifyLead(
            db,
            project.id,
            fresh.id,
            'qualification',
            fresh.name + ' needs research.',
            fresh.assigned_to,
          );
        return;
      }
      const stamp = now();
      const nextStatus: LeadStatus = input.decision === 'QUALIFIED' ? 'QUALIFIED' : 'DISQUALIFIED';
      db.prepare(
        'UPDATE leads SET status=?,reviewed=1,updated_at=? WHERE id=? AND project_id=?',
      ).run(nextStatus, stamp, fresh.id, project.id);

      if (input.decision === 'QUALIFIED') {
        markQualified(db, { projectId: project.id, leadId: fresh.id, user: user });
        const threshold = getQualifyThreshold(db);
        const below = !meetsThreshold(fresh.score, threshold);
        const scoreText = fresh.score ?? 0;
        audit(
          db,
          project.id,
          user.name,
          'lead.checked',
          fresh.name +
            ': ' +
            (below ? 'Qualified below the threshold' : 'Qualified') +
            ' (score ' +
            scoreText +
            ', threshold ' +
            threshold +
            ')',
        );
      } else {
        const eventReason = detail;
        markNotAFit(db, {
          projectId: project.id,
          leadId: fresh.id,
          user,
          reason: eventReason,
        });
        // Safety net: stop any queued or blocked campaign enrollments.
        db.prepare(
          `UPDATE funnel_enrollments
           SET status='STOPPED', stop_cause='NOT_A_FIT', reason='Marked not a fit.', updated_at=?
           WHERE project_id=? AND lead_id=? AND status IN ('QUEUED','BLOCKED')`,
        ).run(stamp, project.id, fresh.id);
        // Free-form reason_text stays out of the audit detail.
        audit(
          db,
          project.id,
          user.name,
          'lead.checked',
          fresh.name + ': Not a fit (' + input.reason + ')',
        );
      }

      // Notify the owner only when a Manager decides for them.
      if (
        user.role === 'admin' &&
        fresh.assigned_to !== null &&
        fresh.assigned_to !== user.id
      ) {
        notifyLead(
          db,
          project.id,
          fresh.id,
          'qualification',
          user.name +
            ' marked ' +
            fresh.name +
            (input.decision === 'QUALIFIED' ? ' qualified.' : ' not a fit.'),
          fresh.assigned_to,
        );
      }
    })();
  }

  app.get('/api/projects/:projectId/decision-insights', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rows = db
      .prepare(
        `SELECT json_extract(q.result_json,'$.decision') AS recommendation,r.decision AS choice,count(*) AS total
    FROM qualification_runs q JOIN reviews r ON r.run_id=q.id
    WHERE q.project_id=? AND r.id=(SELECT MAX(last.id) FROM reviews last WHERE last.run_id=q.id)
    GROUP BY recommendation,r.decision`,
      )
      .all(project.id);
    res.json(rows);
  });
  app.get('/api/projects/:projectId/not-a-fit', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.user.role !== 'admin') {
      throw new HttpError(403, 'Only a Manager can view the weekly not a fit list.');
    }
    const { days } = notAFitQuerySchema.parse(req.query);
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const rows = db
      .prepare(
        `SELECT
           l.id AS lead_id,
           l.name AS name,
           e.reason AS reason,
           e.created_by AS decided_by,
           e.created_at AS decided_at,
           l.score AS score
         FROM leads l
         JOIN lead_status_events e
           ON e.project_id = l.project_id
          AND e.lead_id = l.id
          AND e.id = (
            SELECT MAX(s.id) FROM lead_status_events s
            WHERE s.project_id = l.project_id AND s.lead_id = l.id
          )
         WHERE l.project_id = ?
           AND l.archived_at IS NULL
           AND e.to_status = 'NOT_A_FIT'
           AND e.created_at >= ?
         ORDER BY e.created_at DESC, e.id DESC`,
      )
      .all(project.id, cutoff) as NotAFitItem[];
    res.json(rows);
  });

  app.post('/api/projects/:projectId/leads/:leadId/reopen', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.user.role !== 'admin') {
      throw new HttpError(403, 'Only a Manager can reopen a company.');
    }
    const leadId = positiveId(req.params.leadId);
    reopenCompany(project, req.user, leadId, req.body);
    res.json(getLead(db, project, leadId));
  });

  function reopenCompany(project: Project, user: User, leadId: number, body: unknown) {
    if (user.role !== 'admin') throw new HttpError(403, 'You cannot make this change.');
    const input = reopenSchema.parse(body);

    db.transaction(() => {
      const fresh = db
        .prepare('SELECT id,name,assigned_to,latest_run_id FROM leads WHERE id=? AND project_id=?')
        .get(leadId, project.id) as
        | { id: number; name: string; assigned_to: number | null; latest_run_id: number | null }
        | undefined;
      if (!fresh) throw new HttpError(404, 'Lead not found in this project.');

      const current = currentStage(db, project.id, fresh.id);
      if (current !== input.from_stage) {
        throw new HttpError(409, 'This company is already ' + stageLabels[current] + '.');
      }

      let restoredStatus: LeadStatus = 'UNREVIEWED';
      if (fresh.latest_run_id !== null) {
        const runRow = db
          .prepare(
            'SELECT result_json FROM qualification_runs WHERE id=? AND lead_id=? AND project_id=?',
          )
          .get(fresh.latest_run_id, fresh.id, project.id) as { result_json: string } | undefined;
        if (runRow) {
          try {
            const parsed = JSON.parse(runRow.result_json) as { decision?: string };
            if (
              parsed.decision === 'QUALIFIED' ||
              parsed.decision === 'NOT_A_TARGET' ||
              parsed.decision === 'NEEDS_REVIEW'
            ) {
              restoredStatus = parsed.decision;
            }
          } catch {
            restoredStatus = 'UNREVIEWED';
          }
        }
      }

      const nextStage: Stage = fresh.assigned_to !== null ? 'ASSIGNED' : 'NEW';
      db.prepare(
        'UPDATE leads SET status=?,reviewed=0,updated_at=? WHERE id=? AND project_id=?',
      ).run(restoredStatus, now(), fresh.id, project.id);
      moveStage(db, {
        projectId: project.id,
        leadId: fresh.id,
        from: 'NOT_A_FIT',
        to: nextStage,
        reason: 'Reopened',
        user,
      });
    })();
  }
  return { reopenCompany, decideCompany };
}
