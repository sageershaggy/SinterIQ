import { ProviderBusy } from './provider-retry';
import {
  AiUnavailable,
  contextOf,
  dispatchContext,
  jobToken,
  withDispatch,
  type JobToken,
} from './ai-dispatch';
import { discoverySelection } from './discovery';
import { qualificationTransaction, requestQualificationCode, verifyQualificationCode, type CombinedSelection, type ConfirmCombined } from './qualification-code';
import type { Send } from './email';
import type { Secrets } from './database';
import type { QualificationConfirmation } from '../shared/qualification-jobs';
import { optionalGenerationConfig, requireGenerationConfig, type ProjectAiResolution } from './ai-task-config';
import { signalQualificationCount, signalSelection } from './signals';
import { currentTraceId, tracedJob } from "./request-telemetry";
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { HttpError, positiveId, providerQuota, providerRateLimit, QualificationFormatError } from './validation';
import {
  checkBatchSize,
  requireSingleSlot,
  runSingleCheck,
  singleBusy,
  selectionDigest,
  qualificationEstimate,
  qualificationLimits,
  qualificationStopReason,
  requireQualificationBudget,
  requireQualificationPrice,
  checkHourlyAllowance,
  qualificationPricing,
  QualificationStop,
  reviewEstimate,
  verifyEstimate,
} from './qualification-limits';
import { notifyProject } from './notifications';
import { leadSummary, qualificationStateSql } from './lead-filters';
import {
  maxJobLeadIds,
  projectWideScopes,
  qualificationJobScopes,
  qualificationJobBusy,
  recentAnalysisMinutes,
  type QualificationJob,
  type RunningAnalyses,
  type RunningAnalysisJob,
  type QualificationJobScope,
  type QualificationJobState,
  type QualificationJobStatus,
} from '../shared/qualification-jobs';
import type { Decision, Project, User } from '../shared/types';

/**
 * Project qualification jobs: "requalify these leads on the current training", run on the server
 * one lead at a time, through exactly the function the single-lead endpoint uses (qualifyLead in
 * server/app.ts). A job never judges differently from a person pressing the button; it only saves
 * them pressing it four hundred times, and keeps going when they close the tab.
 *
 * - One running job per project (a partial unique index), so two people cannot spend the budget
 *   twice, and one lead at a time per project, so a job never crowds out a person's own analyses.
 * - The leads are fixed when the job starts. A lead whose turn comes when it is already current on
 *   the job's training is skipped: someone qualified it meanwhile, or (for 'all') this job did.
 * - Stop takes effect once the lead in progress is finished; nothing half-saved is left behind.
 * - A changed training stops the job: everything after the change would be judged on rules that
 *   are no longer the published ones, and qualifyLead would refuse it anyway.
 * - A failure is recorded against its lead and the job moves on. Three failures in a row that
 *   point at the provider (no key, refused key, no credits, rate limit) stop it, because every
 *   lead after them would fail the same way.
 * - State lives in the database, so a restart picks a running job up where it was.
 */

type QualifyLead = (
  project: Project,
  leadId: number,
  actor: string,
  starter: User,
  pricing?: string,
) => Promise<{ result: { decision: Decision } }>;
/** What one runner step did. 'wait' means an analysis slot was busy; try again shortly. */
export type JobStep = 'idle' | 'next' | 'wait' | 'finished';

interface JobRow {
  route_fingerprint: string | null;
  pricing: string | null;
  parent_trace_id?:string|null;
  id: number;
  project_id: number;
  status: QualificationJobStatus;
  scope: QualificationJobScope;
  training_version: number;
  training_revision: number;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  failure_streak: number;
  current_lead_id: number | null;
  stop_requested_by: string | null;
  last_error: string;
  provider_reset_at: number | null;
  codex_since: string | null;
  created_by_id: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}
interface LeadState {
  id: number;
  name: string;
  archived_at: string | null;
  latest_run_id: number | null;
  training_version: number | null;
  qualified_revision: number | null;
  revision: number;
}

/** A busy analysis slot clears in seconds; an unexpected runner error is given longer. */
const RETRY_MS = 5_000;
const ERROR_RETRY_MS = 60_000;
/** Consecutive provider-shaped failures that stop a job. */
const SYSTEMIC_LIMIT = 3;
const decisions: Decision[] = ['QUALIFIED', 'NOT_A_TARGET', 'NEEDS_REVIEW'];
const scopeLabels: Record<QualificationJobScope, string> = {
  stale: 'leads needing requalification',
  raw: 'leads never analysed',
  stale_and_raw: 'leads needing requalification and leads never analysed',
  all: 'every lead in the project',
  ids: 'selected leads',
};

const startSchema = z
  .object({
    scope: z.enum(qualificationJobScopes),
    // Project-wide counts can grow while the confirmation dialog is open.
    confirmation_token: z.string().optional(),
    verification_code: z.string().max(64).optional(),
    confirmed_count: z.number().int().positive().optional(),
    lead_ids: z.array(z.number().int().positive()).min(1).max(maxJobLeadIds).optional(),
    /**
     * 'all' only: also redo leads already Qualified on the current training. Off by default —
     * their research and verdict are current, and redoing them spends credits for nothing.
     */
    include_qualified: z.boolean().default(false),
  })
  .strict()
  .refine((input) => (input.scope === 'ids') === Boolean(input.lead_ids), {
    message: 'List the leads to qualify with the "ids" scope, and only with it.',
    path: ['lead_ids'],
  });

const estimateRequest = z
  .object({
    selection: z.union([
      startSchema,
      z.object({ signal_ids: z.array(z.number().int().positive()).min(1).max(50) }).strict(),
      z.object({ leads: discoverySelection }).strict(),
    ]),
  })
  .strict();

const codeRequest = estimateRequest.extend({ confirmation_token: z.string().max(200) });

/** single() in server/app.ts refuses a second analysis of one lead, or a fourth at once. */
function isBusy(error: unknown) {
  return (
    !(error instanceof AiUnavailable) &&
    error instanceof HttpError &&
    (error.status === 409 || error.status === 429) &&
    (error.message === singleBusy || /already running/i.test(error.message))
  );
}
/** Failures every following lead would hit too: the provider, its key or its budget. */
function isSystemic(error: unknown) {
  return (
    !(error instanceof AiUnavailable) &&
    error instanceof HttpError &&
    /configure an ai provider|authentication failed|api key|permission denied|credits|quota|rate limit|too many requests|HTTP 40[123]|HTTP 429|model .*not found/i.test(
      error.message,
    )
  );
}
/**
 * A failure that is about this minute rather than about this lead: the work ran past the
 * deadline that frees a busy slot, or the provider did not answer in time. Running the same lead
 * again is a fair thing to do, and usually works. Anything else — a refused key, no credits, a
 * model that does not exist, an answer that would not validate — would fail the same way twice.
 */
function retryable(error: unknown) {
  if (error instanceof AiUnavailable || !(error instanceof HttpError)) return false;
  if (error.status === 504) return true;
  return /timed out|took longer than|could not connect|was abandoned/i.test(error.message);
}

/**
 * What the progress panel says about a failed lead. Provider messages can quote the provider's
 * own error text, so they are reduced to what happened; our own refusals are already plain.
 */
function shortReason(error: unknown) {
  if (error instanceof AiUnavailable || error instanceof QualificationFormatError) return error.message;
  const message = error instanceof HttpError ? error.message : '';
  if (message.endsWith(providerQuota)) return providerQuota;
  if (message.endsWith(providerRateLimit)) return providerRateLimit;
  if (/configure an ai provider/i.test(message)) return 'No AI provider is configured.';
  if (/authentication failed|api key|permission denied/i.test(message))
    return 'The AI provider refused the API key.';
  if (/HTTP 402|insufficient credits/i.test(message))
    return 'The AI provider account is out of credits.';
  if (/quota/i.test(message)) return providerQuota;
  if (/rate limit|HTTP 429/i.test(message)) return providerRateLimit;
  if (/model .*not found/i.test(message)) return 'The AI model in Settings was not found.';
  if (/timed out/i.test(message)) return 'The AI provider took too long to answer.';
  if (/could not connect/i.test(message)) return 'The AI provider could not be reached.';
  if (/incomplete/i.test(message))
    return 'The AI returned an incomplete answer; nothing was saved.';
  if (error instanceof HttpError && error.status < 500) return message.slice(0, 200);
  return 'The analysis could not be completed; nothing was saved for this lead.';
}
const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);

export function createQualificationJobs(deps: {
  db: DB;
  secrets: Secrets;
  deliver: Send;
  getProject: (db: DB, id: number, user?: User) => Project;
  qualifyLead: QualifyLead;
  resolveProjectAi: (id: number) => ProjectAiResolution;
  /** Rate limit for starting a job, shared with the other AI actions. */
  limit?: RequestHandler;
  /** False leaves the runner to the caller (tests step it with runNext and drain). */
  autoRun?: boolean;
  /** How often a lead in progress re-reads the stop flag. Tests shorten it. */
  haltPollMs?: number;
  /** How long a stop waits for the lead in progress before leaving it. Tests shorten it. */
  stopGraceMs?: number;
}) {
  const { db } = deps;
  const autoRun = deps.autoRun !== false;
  /** The step in progress per project: at most one lead is ever being qualified per project. */
  const inFlight = new Map<number, Promise<JobStep>>();
  /** Background loops per project, while autoRun is on. */
  const loops = new Map<number, Promise<void>>();

  const jobById = (id: number) =>
    db.prepare('SELECT * FROM qualification_jobs WHERE id=?').get(id) as JobRow | undefined;
  const runningJob = (projectId: number) =>
    db
      .prepare("SELECT * FROM qualification_jobs WHERE project_id=? AND status='RUNNING'")
      .get(projectId) as JobRow | undefined;
  const nextItem = (jobId: number) =>
    db
      .prepare(
        // Untried leads first: a lead put back after running past its deadline goes behind
        // them, so one slow lead cannot hold up the rest by being retried straight away.
        "SELECT id,lead_id,attempts FROM qualification_job_items WHERE job_id=? AND status='PENDING' ORDER BY attempts, id LIMIT 1",
      )
      .get(jobId) as { id: number; lead_id: number; attempts: number } | undefined;
  const count = (sql: string, ...params: unknown[]) =>
    (db.prepare(sql).get(...params) as { n: number }).n;

  /** Decisions reached by this job's own runs. */
  function outcomes(jobId: number) {
    const rows = db
      .prepare(
        "SELECT decision,COUNT(*) n FROM qualification_job_items WHERE job_id=? AND status='DONE' GROUP BY decision",
      )
      .all(jobId) as Array<{ decision: Decision; n: number }>;
    return Object.fromEntries(
      decisions.map((decision) => [
        decision,
        rows.find((row) => row.decision === decision)?.n ?? 0,
      ]),
    ) as Record<Decision, number>;
  }

  /** The non-archived leads a scope covers, most promising first so they are current soonest. */
  function scopeLeads(
    project: Project,
    scope: QualificationJobScope,
    ids: number[],
    includeQualified = false,
  ) {
    const where = ['l.project_id=?', 'l.archived_at IS NULL'];
    const params: number[] = [project.id];
    const state = qualificationStateSql(project);
    if (scope === 'stale') where.push(state + "='REQUALIFY'");
    else if (scope === 'raw') where.push(state + "='RAW'");
    else if (scope === 'stale_and_raw') where.push(state + " IN ('REQUALIFY','RAW')");
    // A lead already Qualified on this training keeps its result unless asked for explicitly.
    else if (scope === 'all' && !includeQualified) where.push(state + "<>'QUALIFIED'");
    else if (scope === 'ids') {
      where.push('l.id IN (' + ids.map(() => '?').join(',') + ')');
      params.push(...ids);
    }
    return (
      db
        .prepare(
          'SELECT l.id FROM leads l WHERE ' +
            where.join(' AND ') +
            ' ORDER BY l.score IS NULL,l.score DESC,l.id',
        )
        .all(...params) as Array<{ id: number }>
    ).map((row) => row.id);
  }

  function jobSelection(input: z.infer<typeof startSchema>, leads: number[]) {
    return {
      scope: input.scope,
      include_qualified: input.include_qualified,
      ids: [...leads].sort((a, b) => a - b),
    };
  }

  function resolveSelection(
    project: Project,
    user: Pick<User, 'role'>,
    selection: z.infer<typeof estimateRequest>['selection'],
  ) {
    if ('signal_ids' in selection) {
      const ids = [...new Set(selection.signal_ids)];
      const count = signalQualificationCount(db, project, ids);
      return { count, digest: selectionDigest(count, signalSelection(db, project, ids)) };
    }
    if ('leads' in selection) {
      const count = selection.leads.length;
      return { count, digest: selectionDigest(count, selection) };
    }
    if (selection.scope !== 'ids' && user.role !== 'admin')
      throw new HttpError(403, 'Only Managers can requalify across a project.');
    const leads = scopeLeads(
      project,
      selection.scope,
      selection.lead_ids ?? [],
      selection.include_qualified,
    );
    return {
      count: leads.length,
      digest: selectionDigest(leads.length, jobSelection(selection, leads)),
    };
  }

  function confirm(
    project: Project,
    user: User,
    target: { count: number; selection: object },
    input: QualificationConfirmation,
    actualCount: number,
    consume: boolean,
  ) {
    const config = requireGenerationConfig(deps.resolveProjectAi(project.id));
    const prices = requireQualificationPrice(db, config, actualCount > 1);
    const pricing = qualificationPricing(db, config, prices);
    const token = input.confirmation_token;
    if (token === undefined) {
      checkBatchSize(db, user, actualCount);
      if (actualCount > 1) throw new HttpError(409, reviewEstimate);
      return pricing;
    }
    // Discovery quotes all validated rows, including duplicates. Never skip a supplied
    // estimate if the number of eligible companies drops to one or zero.
    const required = target.count > 1 && qualificationLimits(db).email_code_required;
    const digest = selectionDigest(target.count, target.selection);
    verifyEstimate(
      user.id,
      project.id,
      digest,
      pricing,
      token,
      required && !!input.verification_code,
    );
    checkBatchSize(db, user, actualCount);
    if (required)
      verifyQualificationCode(db, project, user, token, digest, input.verification_code, consume);
    return pricing;
  }

  const preflight: ConfirmCombined = (project, user, context, input, actualCount) => {
    // Roll back a confirmed import/accept so the selection can be retried unchanged.
    // Legacy unconfirmed imports still save and return a warning on a project conflict.
    const busy = runningJob(project.id);
    if (busy && input.confirmation_token) throw new HttpError(409, qualificationJobBusy);
    if (!busy && actualCount === 1) requireSingleSlot(db, user.id);
    confirm(project, user, context, input, actualCount, false);
  };

  function start(project: Project, user: User, input: z.infer<typeof startSchema>, context?: CombinedSelection) {
    if (project.archived_at)
      throw new HttpError(409, 'This project is archived. Restore it first.');
    if (projectWideScopes.includes(input.scope) && user.role !== 'admin')
      throw new HttpError(
        403,
        'Only an administrator can requalify leads across the project, because it spends AI credits on every one of them.',
      );
    if (!project.active_version || project.revision !== project.trained_revision)
      throw new HttpError(409, 'Publish the current project training before qualifying leads.');
    requireQualificationBudget(db, project.id);

    const id = qualificationTransaction(db, () => {
      const leads = scopeLeads(
        project,
        input.scope,
        [...new Set(input.lead_ids || [])],
        input.include_qualified,
      );
      if (leads.length === 1) requireSingleSlot(db, user.id);
      if (runningJob(project.id)) throw new HttpError(409, qualificationJobBusy);
      const target = context ?? { count: leads.length, selection: jobSelection(input, leads) };
      const pricing = confirm(project, user, target, input, leads.length, true);
      if (!leads.length)
        throw input.scope === 'ids'
          ? new HttpError(404, 'No matching leads in this project.')
          : input.scope === 'all'
            ? new HttpError(
                409,
                'Every lead is already Qualified on this training. Include the qualified leads to redo them anyway.',
              )
            : new HttpError(409, 'There are no ' + scopeLabels[input.scope] + ' to qualify.');
      if (input.confirmed_count !== undefined && leads.length > input.confirmed_count)
        throw new HttpError(409, 'More companies now match. Reload to review the new estimate.');
      checkHourlyAllowance(db, user);
      const at = now();
      const jobId = Number(
        db
          .prepare(
            `INSERT INTO qualification_jobs (project_id,status,scope,training_version,training_revision,total,created_by_id,created_by,created_at,updated_at)
            VALUES (?,'RUNNING',?,?,?,?,?,?,?,?)`,
          )
          .run(
            project.id,
            input.scope,
            project.active_version,
            project.trained_revision,
            leads.length,
            user.id,
            user.name,
            at,
            at,
          ).lastInsertRowid,
      );
      db.prepare(
        'UPDATE qualification_jobs SET route_fingerprint=?,parent_trace_id=?,pricing=? WHERE project_id=? AND id=?',
      ).run(
        dispatchContext(db, project.id, 'qualification').fingerprint,
        currentTraceId(),
        leads.length > 1 ? pricing : null,
        project.id,
        jobId,
      );
      const insert = db.prepare(
        "INSERT INTO qualification_job_items (job_id,project_id,lead_id,status) VALUES (?,?,?,'PENDING')",
      );
      for (const leadId of leads) insert.run(jobId, project.id, leadId);
      audit(
        db,
        project.id,
        user.name,
        'qualification_job.started',
        'Qualifying ' +
          plural(leads.length, 'lead') +
          ' (' +
          scopeLabels[input.scope] +
          ') on training v' +
          project.active_version +
          ', one at a time.',
      );
      return jobId;
    });
    kick(project.id);
    return id;
  }

  /** The one-line account used for the audit trail and the project update. */
  function summary(job: JobRow, status: 'DONE' | 'STOPPED', reason: string) {
    const counts = outcomes(job.id);
    const processed = job.done + job.failed + job.skipped;
    const pending = count(
      "SELECT COUNT(*) n FROM qualification_job_items WHERE job_id=? AND status='PENDING'",
      job.id,
    );
    const results =
      counts.QUALIFIED +
      ' qualified, ' +
      counts.NOT_A_TARGET +
      ' not a target, ' +
      counts.NEEDS_REVIEW +
      ' need review';
    const extra = [
      job.failed ? job.failed + ' failed' : '',
      job.skipped ? job.skipped + ' skipped' : '',
    ].filter(Boolean);
    // A job that reached the end with leads it could not judge has not qualified them, and
    // saying only "finished" invites the reader to think it has. The number that got no verdict
    // is said plainly, with what to do about it. Only failures count: a skipped lead was passed
    // over because it already had a current verdict, or had gone, and neither is left waiting.
    const unjudged = job.failed;
    return status === 'DONE'
      ? 'Qualification finished on training v' +
          job.training_version +
          ': ' +
          results +
          ' (' +
          [plural(processed, 'lead'), ...extra].join(', ') +
          ')' +
          (unjudged
            ? '. ' +
              plural(unjudged, 'lead') +
              ' got no verdict and ' +
              (unjudged === 1 ? 'is' : 'are') +
              ' still waiting — run the job again to pick ' +
              (unjudged === 1 ? 'it' : 'them') +
              ' up.'
            : '')
      : 'Qualification stopped on training v' +
          job.training_version +
          ' after ' +
          processed +
          ' of ' +
          (processed + pending) +
          ' leads: ' +
          results +
          (extra.length ? ', ' + extra.join(', ') : '') +
          '. ' +
          reason;
  }

  /**
   * Ends a running job, once. The job row disappears with its project, so a job whose project was
   * deleted under it simply ends here without writing anything.
   */
  function finish(jobId: number, status: 'DONE' | 'STOPPED', reason: string) {
    db.transaction(() => {
      const job = jobById(jobId);
      if (!job || job.status !== 'RUNNING') return;
      const at = now();
      db.prepare(
        'UPDATE qualification_jobs SET status=?,last_error=?,current_lead_id=NULL,finished_at=?,updated_at=? WHERE id=?',
      ).run(status, reason, at, at, job.id);
      const line = summary(job, status, reason);
      audit(
        db,
        job.project_id,
        job.stop_requested_by || job.created_by,
        status === 'DONE' ? 'qualification_job.finished' : 'qualification_job.stopped',
        line,
      );
      notifyProject(db, job.project_id, 'qualification_job', line);
    })();
  }

  /** Why a running job must not take its next lead, or '' when it may. */
  function haltReason(job: JobRow) {
    if (job.stop_requested_by) return 'Stopped by ' + job.stop_requested_by + '.';
    if (job.failure_streak >= SYSTEMIC_LIMIT) {
      const last = db
        .prepare(
          "SELECT error FROM qualification_job_items WHERE job_id=? AND status='FAILED' ORDER BY updated_at DESC,id DESC LIMIT 1",
        )
        .get(job.id) as { error: string } | undefined;
      return (
        'Stopped after ' +
        SYSTEMIC_LIMIT +
        ' failures in a row: ' +
        (last?.error || 'the AI provider is not answering.') +
        (last?.error === providerQuota || last?.error === providerRateLimit
          ? ''
          : ' Fix it in Settings, then start again.')
      );
    }
    const project = db
      .prepare('SELECT active_version,revision,trained_revision,archived_at FROM projects WHERE id=?')
      .get(job.project_id) as
      | {
          active_version: number | null;
          revision: number;
          trained_revision: number | null;
          archived_at: string | null;
        }
      | undefined;
    if (project?.archived_at) return 'Project was archived.';
    try {
      const config = requireGenerationConfig(deps.resolveProjectAi(job.project_id));
      if (contextOf(config)?.fingerprint !== job.route_fingerprint)
        return new AiUnavailable('settings_changed').message;
      const prices = requireQualificationPrice(db, config, job.total > 1);
      if (job.pricing && job.pricing !== qualificationPricing(db, config, prices)) return reviewEstimate;
    } catch (error) {
      if (error instanceof AiUnavailable || error instanceof QualificationStop) return error.message;
      throw error;
    }
    if (
      !project ||
      project.active_version !== job.training_version ||
      project.trained_revision !== job.training_revision ||
      project.revision !== project.trained_revision
    )
      return 'Training changed — start again on the new version.';
    // The job spends on its starter's behalf, so it ends with their access.
    const starter = db
      .prepare('SELECT id,username,name,role,active FROM accounts WHERE id=?')
      .get(job.created_by_id) as (User & { active: number }) | undefined;
    if (!starter?.active) return job.created_by + ' can no longer sign in.';
    if (
      starter.role === 'researcher' &&
      (job.scope !== 'ids' || job.total > qualificationLimits(db).bda_batch_size)
    )
      return 'This job exceeds the current BDA qualification limit. Ask a Manager to start it again.';
    if (starter.role === 'sales') return job.created_by + ' can no longer run qualifications.';
    try {
      deps.getProject(db, job.project_id, starter);
    } catch {
      return job.created_by + ' no longer has access to this project.';
    }
    return '';
  }

  /** Records one lead's outcome; nothing happens if the item went with a deleted lead. */
  function settle(
    job: JobRow,
    itemId: number,
    status: 'DONE' | 'FAILED' | 'SKIPPED',
    detail: { decision?: Decision; error?: string; systemic?: boolean } = {},
  ) {
    db.transaction(() => {
      const changed = db
        .prepare(
          "UPDATE qualification_job_items SET status=?,decision=?,error=?,updated_at=? WHERE id=? AND job_id=? AND status='PENDING'",
        )
        .run(status, detail.decision ?? null, detail.error ?? '', now(), itemId, job.id);
      if (!changed.changes) return;
      const counter = status === 'DONE' ? 'done' : status === 'FAILED' ? 'failed' : 'skipped';
      // A success or an ordinary failure breaks a run of provider failures; a skip says nothing.
      const streak =
        status === 'SKIPPED' ? 'failure_streak' : detail.systemic ? 'failure_streak+1' : '0';
      db.prepare(
        `UPDATE qualification_jobs SET ${counter}=${counter}+1,failure_streak=${streak},current_lead_id=NULL,updated_at=? WHERE id=?`,
      ).run(now(), job.id);
    })();
  }

  /**
   * Current on this job's training, and qualified since the job started.
   *
   * A job given a list of ids never skips: those leads were asked for by name, and running them
   * is the whole of the request — the more so since editing a settled lead no longer makes it out
   * of date, which leaves this the way to ask for one again. Every other scope describes a set
   * rather than naming it, so a lead qualified in the meantime is work already done.
   */
  function alreadyCurrent(job: JobRow, lead: LeadState) {
    if (job.scope === 'ids') return false;
    if (
      lead.latest_run_id === null ||
      lead.training_version !== job.training_version ||
      lead.qualified_revision !== lead.revision
    )
      return false;
    const run = db
      .prepare('SELECT created_at FROM qualification_runs WHERE id=? AND project_id=?')
      .get(lead.latest_run_id, job.project_id) as { created_at: string } | undefined;
    return Boolean(run && run.created_at >= job.created_at);
  }

  async function processItem(
    job: JobRow,
    item: { id: number; lead_id: number; attempts: number },
    token: JobToken,
  ) {
    const lead = db
      .prepare(
        'SELECT id,name,archived_at,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE id=? AND project_id=?',
      )
      .get(item.lead_id, job.project_id) as LeadState | undefined;
    if (!lead) return settle(job, item.id, 'SKIPPED', { error: 'The lead was removed.' });
    if (lead.archived_at)
      return settle(job, item.id, 'SKIPPED', { error: 'Archived after the job started.' });
    if (alreadyCurrent(job, lead))
      return settle(job, item.id, 'SKIPPED', {
        error: 'Already qualified on training v' + job.training_version + '.',
      });
    db.prepare('UPDATE qualification_jobs SET provider_reset_at=NULL,current_lead_id=?,updated_at=? WHERE id=?').run(
      lead.id,
      now(),
      job.id,
    );
    try {
      // Read again for every lead: the project row carries the revision qualifyLead checks.
      const starter = db
        .prepare('SELECT id,username,name,role FROM accounts WHERE id=?')
        .get(job.created_by_id) as User;
      const project = deps.getProject(db, job.project_id, starter);
      const ctx = dispatchContext(db, project.id, 'qualification', token);
      if (ctx.fingerprint !== job.route_fingerprint) throw new AiUnavailable('settings_changed');
      const qualify = () =>
        withDispatch(ctx, () =>
          deps.qualifyLead(project, lead.id, job.created_by, starter, job.pricing ?? undefined),
        );
      const { result } = await tracedJob(
        db,
        {
          project: job.project_id,
          lead: lead.id,
          name: 'qualification',
          parent: job.parent_trace_id ?? null,
        },
        job.total === 1 ? () => runSingleCheck(db, starter.id, qualify, true) : qualify,
      );
      if (!token.cancelled) settle(job, item.id, 'DONE', { decision: result.decision });
    } catch (error) {
      if (!db.open) return;
      token.cancel();
      const current = jobById(job.id);
      // Deleted with its project while this lead was being qualified: nothing left to record.
      if (!current || current.status !== 'RUNNING') return;
      if (error instanceof ProviderBusy && !haltReason(current)) {
        db.prepare('UPDATE qualification_jobs SET provider_reset_at=?,current_lead_id=NULL,updated_at=? WHERE project_id=? AND id=?')
          .run(error.reset, now(), job.project_id, job.id);
        return 'wait' as const;
      }
      if (error instanceof AiUnavailable || error instanceof QualificationStop) {
        finish(job.id, 'STOPPED', current.stop_requested_by ? haltReason(current) : error.message);
        return;
      }
      if (isBusy(error) || haltReason(current).startsWith('Training changed')) {
        // Not this lead's failure. It stays queued; a busy slot is retried and a changed
        // training stops the job at the next check.
        db.prepare('UPDATE qualification_jobs SET current_lead_id=NULL WHERE id=?').run(job.id);
        return isBusy(error) ? ('wait' as const) : undefined;
      }
      if (!(error instanceof HttpError))
        console.error(
          '[qualification] Lead failed in a job:',
          (error as { code?: string; name?: string })?.code ||
            (error as { name?: string })?.name ||
            'UnknownError',
        );
      /*
       * A lead abandoned for running past its deadline, or whose provider call timed out, is put
       * back for one more go rather than written off. Neither says anything about the lead: a
       * qualification researches, crawls the company's site and calls the model several times,
       * and on a slow run that work can outlast the deadline meant to catch a wedged one. Before
       * this, such a lead was recorded as failed, the job still finished as done, and the lead
       * was left unqualified with nothing asking anyone to run it again.
       */
      if (retryable(error) && item.attempts < 1) {
        db.prepare(
          'UPDATE qualification_job_items SET attempts=attempts+1,error=?,updated_at=? WHERE id=? AND job_id=?',
        ).run(shortReason(error) + ' Trying once more.', now(), item.id, job.id);
        db.prepare('UPDATE qualification_jobs SET current_lead_id=NULL,updated_at=? WHERE id=?').run(
          now(),
          job.id,
        );
        console.error(
          '[qualification] Lead ' + lead.id + ' will be tried again: ' + shortReason(error),
        );
        return;
      }
      settle(job, item.id, 'FAILED', { error: shortReason(error), systemic: isSystemic(error) });
    }
  }

  /**
   * Resolves with a halt reason while a lead is still being qualified, so Stop does not have to
   * wait for that lead. Stop is a row in the database, and the runner used to read it only
   * between leads: a lead that took minutes — or hung — left Stop pending for exactly as long,
   * and one that hung held it indefinitely. After the grace period, cancel remaining work
   * and leave the item PENDING so a later confirmed job can pick it up again.
   */
  function watchForHalt(jobId: number) {
    let cancel = () => {};
    const halted = new Promise<string>((resolve) => {
      const tick = setInterval(() => {
        const job = jobById(jobId);
        const reason = !job || job.status !== 'RUNNING' ? 'Stopped.' : haltReason(job);
        if (reason) {
          clearInterval(tick);
          resolve(reason);
        }
      }, deps.haltPollMs ?? 2000);
      tick.unref?.();
      cancel = () => clearInterval(tick);
    });
    return { halted, cancel };
  }

  /** One step: check the job may continue, then qualify (or skip) its next lead. */
  async function advance(projectId: number): Promise<JobStep> {
    const job = runningJob(projectId);
    if (!job) return 'idle';
    const halt = haltReason(job) || qualificationStopReason(db, projectId);
    if (halt) {
      finish(job.id, 'STOPPED', halt);
      return 'finished';
    }
    if (job.provider_reset_at && job.provider_reset_at > Date.now()) return 'wait';
    const item = nextItem(job.id);
    if (!item) {
      finish(job.id, 'DONE', '');
      return 'finished';
    }
    const watch = watchForHalt(job.id);
    // Stop allows this lead to finish until the job stops or its grace period expires.
    const token = jobToken(
      Infinity,
      () =>
        !!db
          .prepare(
            "SELECT 1 FROM qualification_jobs WHERE project_id=? AND id=? AND status='RUNNING' AND current_lead_id=?",
          )
          .get(projectId, job.id, item.lead_id),
    );
    const handover = {
      done: !!job.codex_since,
      record() {
        handover.done = true;
        if (db.open)
          db.prepare(
            'UPDATE qualification_jobs SET codex_since=COALESCE(codex_since,?) WHERE project_id=? AND id=?',
          ).run(now(), projectId, job.id);
      },
    };
    token.handover = handover;
    const lead = processItem(job, item, token);
    // Once the watch wins nothing awaits this any more, and an unhandled rejection would take
    // the process down. processItem records its own failures, so the outcome is already kept.
    lead.catch(() => {});
    const outcome = await Promise.race([
      lead.then((step) => ({ reason: '', step })),
      watch.halted.then((reason) => ({ reason, step: undefined })),
    ]);
    watch.cancel();
    if (outcome.reason) {
      // Stop still finishes the lead in progress and keeps its work — that is what the button
      // promises and what a reviewer expects. It just no longer waits for ever: a lead that has
      // stopped responding is left for a later job instead of holding the stop open. One hung
      // lead kept a job "stopping" for 69 minutes before this.
      const finished = await Promise.race([
        lead.then(() => true),
        new Promise<false>((resolve) => {
          const grace = setTimeout(() => resolve(false), deps.stopGraceMs ?? 30_000);
          grace.unref?.();
        }),
      ]);
      token.cancel();
      const after = jobById(job.id);
      if (after && after.status === 'RUNNING')
        finish(
          job.id,
          'STOPPED',
          finished
            ? outcome.reason
            : outcome.reason + ' The lead in progress stopped responding and was left for a later job.',
        );
      return 'finished';
    }
    if (outcome.step === 'wait') return 'wait';
    // Stop, a training change or a run of provider failures takes effect right after this lead.
    const after = jobById(job.id);
    if (!after || after.status !== 'RUNNING') return 'finished';
    const reason = haltReason(after) || qualificationStopReason(db, projectId);
    if (reason) {
      finish(after.id, 'STOPPED', reason);
      return 'finished';
    }
    if (!nextItem(after.id)) {
      finish(after.id, 'DONE', '');
      return 'finished';
    }
    return 'next';
  }

  /** Runs one step for a project, or joins the one already running there. */
  function runNext(projectId: number): Promise<JobStep> {
    const running = inFlight.get(projectId);
    if (running) return running;
    const step = advance(projectId).finally(() => inFlight.delete(projectId));
    inFlight.set(projectId, step);
    return step;
  }
  /** Steps until the project's job is finished or has to wait (tests drive the runner this way). */
  async function drain(projectId: number) {
    for (;;) {
      const step = await runNext(projectId);
      if (step !== 'next') return step;
    }
  }

  /**
   * The background loop for one project. Timers are unref'd, so a waiting job never holds the
   * process open, and a restart resumes from the database instead.
   */
  function kick(projectId: number) {
    if (!autoRun || loops.has(projectId)) return;
    const retry = (delay: number) => void setTimeout(() => kick(projectId), delay).unref();
    const loop = (async () => {
      try {
        for (;;) {
          const step = await runNext(projectId);
          if (step === 'wait') return retry(RETRY_MS);
          if (step !== 'next') return;
        }
      } catch (error) {
        if (!db.open) return;
        console.error(
          '[qualification] Job paused:',
          (error as { code?: string })?.code || (error as Error)?.name || 'UnknownError',
        );
        retry(ERROR_RETRY_MS);
      }
    })().finally(() => loops.delete(projectId));
    loops.set(projectId, loop);
  }
  /** Picks up every job that was running when the server last stopped. */
  function resume() {
    for (const { project_id } of db
      .prepare("SELECT project_id FROM qualification_jobs WHERE status='RUNNING'")
      .all() as Array<{ project_id: number }>)
      kick(project_id);
  }
  /** Resolves once no background loop is running (tests use it with autoRun on). */
  async function idle() {
    while (loops.size) await Promise.all([...loops.values()]);
  }

  function view(job: JobRow, viewer: Pick<User, 'id' | 'role'>): QualificationJob {
    const pending = count(
      "SELECT COUNT(*) n FROM qualification_job_items WHERE job_id=? AND status='PENDING'",
      job.id,
    );
    const current = job.current_lead_id
      ? (db
          .prepare('SELECT id,name FROM leads WHERE id=? AND project_id=?')
          .get(job.current_lead_id, job.project_id) as { id: number; name: string } | undefined)
      : undefined;
    const failures = db
      .prepare(
        `SELECT i.lead_id,l.name lead_name,i.error FROM qualification_job_items i
        JOIN leads l ON l.id=i.lead_id AND l.project_id=i.project_id
        WHERE i.job_id=? AND i.status='FAILED' ORDER BY i.updated_at,i.id LIMIT 5`,
      )
      .all(job.id) as QualificationJob['failures'];
    return {
      id: job.id,
      project_id: job.project_id,
      status: job.status,
      scope: job.scope,
      training_version: job.training_version,
      total: job.done + job.failed + job.skipped + pending,
      done: job.done,
      failed: job.failed,
      skipped: job.skipped,
      current_lead: current ?? null,
      created_by: job.created_by,
      created_at: job.created_at,
      updated_at: job.updated_at,
      finished_at: job.finished_at,
      stopping: job.status === 'RUNNING' && Boolean(job.stop_requested_by),
      stop_reason: job.last_error,
      ...(job.status === 'RUNNING' && job.provider_reset_at ? { provider_reset_at: job.provider_reset_at } : {}),
      outcomes: outcomes(job.id),
      failures,
      can_stop:
        job.status === 'RUNNING' &&
        viewer.role !== 'sales' &&
        (viewer.role === 'admin' || viewer.id === job.created_by_id),
    };
  }
  function state(project: Project, viewer: Pick<User, 'id' | 'role'>): QualificationJobState {
    const job =
      runningJob(project.id) ||
      (db
        .prepare('SELECT * FROM qualification_jobs WHERE project_id=? ORDER BY id DESC LIMIT 1')
        .get(project.id) as JobRow | undefined);
    // The same partition as the lead list's count tiles, over the leads a job can include.
    const counts = leadSummary(db, project, {
      where: 'l.project_id=? AND l.archived_at IS NULL',
      params: [project.id],
    });
    const ready = Boolean(project.active_version && project.revision === project.trained_revision);
    return {
      job: job ? view(job, viewer) : null,
      counts: {
        requalify: counts.requalify,
        raw: counts.raw,
        total: counts.total,
        qualified: counts.qualified,
      },
      ready,
      training_version: project.active_version,
      can_start_project_wide: !project.archived_at && viewer.role === 'admin',
    };
  }

  /**
   * Every job running in a project the viewer can reach, and those that ended a short while ago,
   * for the header indicator on every page. Membership is the same test getProject makes: a
   * researcher's unassigned projects contribute nothing, so they cannot be probed this way.
   */
  function running(viewer: Pick<User, 'id' | 'role'>): RunningAnalyses {
    const since = new Date(Date.now() - recentAnalysisMinutes * 60_000).toISOString();
    const rows = db
      .prepare(
        `SELECT j.*,p.name project_name FROM qualification_jobs j JOIN projects p ON p.id=j.project_id
        WHERE p.archived_at IS NULL AND (j.status='RUNNING' OR j.finished_at>=?)
          AND (?=1 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=j.project_id AND m.account_id=?))
        ORDER BY j.id DESC LIMIT 50`,
      )
      .all(since, viewer.role === 'admin' ? 1 : 0, viewer.id) as Array<
      JobRow & { project_name: string }
    >;
    const jobs: RunningAnalysisJob[] = rows.map((row) => ({
      ...view(row, viewer),
      project_name: row.project_name,
      mine: row.created_by_id === viewer.id,
    }));
    return {
      running: jobs.filter((job) => job.status === 'RUNNING'),
      recent: jobs.filter((job) => job.status !== 'RUNNING'),
    };
  }

  function install(app: Express) {
    /** The header's "Analysis running" indicator polls this on every page. */
    app.get('/api/analysis/running', (req, res) => {
      res.json(running(req.viewAs ?? req.user));
    });
    const base = '/api/projects/:projectId/qualification-jobs';
    app.get(base + '/estimate', (req, res) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      const viewer = req.viewAs ?? req.user;
      const { count, digest } =
        req.query.signal_ids !== undefined
          ? resolveSelection(project, viewer, {
              signal_ids: z.string().max(1000).parse(req.query.signal_ids).split(',').map(Number),
            })
          : {
              count: z.coerce
                .number()
                .int()
                .positive()
                .max(1_000_000_000)
                .parse(req.query.count ?? 1),
              digest: undefined,
            };
      const config = optionalGenerationConfig(deps.resolveProjectAi(project.id));
      res
        .set('Cache-Control', 'no-store')
        .json(qualificationEstimate(db, config, count, viewer, project.id, digest));
    });
    // Discovery rows may contain contact data. Keep selections out of URLs.
    app.post(base + '/estimate', (req, res) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      const { selection } = estimateRequest.parse(req.body);
      const { count, digest } = resolveSelection(project, req.user, selection);
      const config = optionalGenerationConfig(deps.resolveProjectAi(project.id));
      res
        .set('Cache-Control', 'no-store')
        .json(qualificationEstimate(db, config, count, req.user, project.id, digest));
    });
    /** The running job (or the last one) and the counts the start dialog offers. */
    app.get(base + '/current', (req, res) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      res.json(state(project, req.viewAs ?? req.user));
    });
    const limit: RequestHandler = deps.limit || ((_req, _res, next) => next());
    app.post(base + '/code', limit, async (req, res) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      const { confirmation_token, selection } = codeRequest.parse(req.body);
      const { count, digest } = resolveSelection(project, req.user, selection);
      const config = requireGenerationConfig(deps.resolveProjectAi(project.id));
      const estimate = qualificationEstimate(db, config, count, req.user, project.id, digest);
      verifyEstimate(
        req.user.id,
        project.id,
        digest,
        qualificationPricing(db, config),
        confirmation_token,
      );
      checkBatchSize(db, req.user, count);
      await requestQualificationCode(deps, project, req.user, confirmation_token, digest, estimate);
      res.set('Cache-Control', 'no-store').json({ sent: true });
    });
    app.post(base, limit, (req, res) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      start(project, req.user, startSchema.parse(req.body));
      res.status(201).json(state(project, req.user));
    });
    /** The starter or an administrator; the lead in progress is finished first. */
    app.post(base + '/:jobId/stop', (req, res) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      const job = db
        .prepare('SELECT * FROM qualification_jobs WHERE id=? AND project_id=?')
        .get(positiveId(req.params.jobId), project.id) as JobRow | undefined;
      if (!job) throw new HttpError(404, 'Qualification job not found in this project.');
      if (job.status !== 'RUNNING')
        throw new HttpError(409, 'This qualification job has already ended.');
      if (req.user.role !== 'admin' && req.user.id !== job.created_by_id)
        throw new HttpError(
          403,
          'Only ' + job.created_by + ' or an administrator can stop this qualification job.',
        );
      db.prepare(
        'UPDATE qualification_jobs SET stop_requested_by=COALESCE(stop_requested_by,?),updated_at=? WHERE id=?',
      ).run(req.user.name, now(), job.id);
      // Nothing in progress: stop now rather than when the runner next looks.
      if (!inFlight.has(project.id))
        finish(job.id, 'STOPPED', 'Stopped by ' + (job.stop_requested_by || req.user.name) + '.');
      res.json(state(project, req.user));
    });
  }

  return { install, start, confirm: preflight, runNext, drain, resume, idle };
}
