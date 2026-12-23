import { randomUUID } from 'node:crypto';
import type { BulkWorker } from '../shared/bulk-import';
import { bulkBlock, bulkHeld } from './bulk-import-schema';
import {
  agyBridge, claudeContainers, codexBridge, containerUrl, maxClaudeContainers, ownComputer, type BridgeRoute,
} from './funding';
import { projectForWork } from './lead-query';
import { canSwitchBridge } from './agy';
import {
  bridgeSlots, bulkSlots, claudeCapacity, claudeConnection, claudeSlots, claudeSlotsReady, learnBridgeSlots, learnClaudeSlots, maxBridgeSlots,
} from './bridge-slots';
import { countResult, workerName, workerPaused } from './worker-controls';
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
  type BulkTask,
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
 * through exactly the function the single-lead endpoint uses (qualifyLead in
 * server/app.ts). A job never judges differently from a person pressing the button; it only saves
 * them pressing it four hundred times, and keeps going when they close the tab.
 *
 * - One running job per project (a partial unique index), so two people cannot spend the budget
 *   twice. Only a bulk job with both subscription bridges runs several checks at once, as many as
 *   the bridges report slots.
 * - The leads are fixed when the job starts. A lead whose turn comes when it is already current on
 *   the job's training is skipped: someone qualified it meanwhile, or (for 'all') this job did.
 * - Stop lets checks in progress finish within the grace period.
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
  pricing: string | undefined,
  onQualified: (decision: Decision) => void,
) => Promise<{ result: { decision: Decision } }>;
/** What one runner step did. 'wait' means an analysis slot was busy; try again shortly. */
export type JobStep = 'idle' | 'next' | 'wait' | 'finished';

interface JobRow {
  task: BulkTask;
  bulk_run_id: number | null;
  workers_json: string | null;
  worker_retry: string;
  worker_failures: string;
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
  codex_unavailable: number;
  created_by_id: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}
type Worker = BridgeRoute['engine'] | 'serial';
/** When a bridge first refused as busy with no finished check since; 0 while it is serving. */
type Lane = { busySince: number };
interface Claim {
  id: number;
  lead_id: number;
  attempts: number;
  claim_id: string;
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
/** How long a full bridge is waited for before the job goes on without it. */
const BUSY_PATIENCE_MS = 5 * 60_000;
/** How often a running bulk job asks the bridges how many checks they run at once. */
const SLOT_CHECK_MS = 60_000;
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
/** The owner's computer went away or could not answer. Our own refusals keep their meaning. */
function lostComputer(error: unknown): error is AiUnavailable {
  return (
    error instanceof AiUnavailable &&
    !['cancelled', 'settings_changed', 'not_allowed', 'input_too_large'].includes(error.code)
  );
}
/** A finished answer that breaks the required format or leaves rules out, even after one retry. */
function badAnswer(error: unknown) {
  return error instanceof HttpError && !(error instanceof AiUnavailable) && error.status === 502;
}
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
const workerOf = (token: JobToken) =>
  token.engine === 'claude' ? workerName(token.helper ?? ownComputer) : token.engine!;
/** Worker names of a bridge's slots. The first is the plain name earlier versions used. */
const laneNames = (engine: 'agy' | 'codex') =>
  Array.from({ length: maxBridgeSlots }, (_, i) => (i ? engine + ':' + (i + 1) : engine));
const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);

export function createQualificationJobs(deps: {
  db: DB;
  secrets: Secrets;
  deliver: Send;
  getProject: (db: DB, id: number, user?: User) => Project;
  qualifyLead: QualifyLead;
  /** The same DNA check a person starts from the company page. */
  runDna: (project: Project, leadId: number, starter: User) => Promise<unknown>;
  resolveProjectAi: (id: number) => ProjectAiResolution;
  /** Rate limit for starting a job, shared with the other AI actions. */
  limit?: RequestHandler;
  /** False leaves the runner to the caller (tests step it with runNext and drain). */
  autoRun?: boolean;
  clock?: () => number;
  /** How often a lead in progress re-reads the stop flag. Tests shorten it. */
  haltPollMs?: number;
  /** How long a stop waits for the lead in progress before leaving it. Tests shorten it. */
  stopGraceMs?: number;
  /** How long a bulk worker waits before looking again. Tests shorten it. */
  workerPollMs?: number;
  /** How long a full bridge is waited for before the job goes on without it. Tests shorten it. */
  busyPatienceMs?: number;
  /** How long a worker on the owner's computer rests after a failure. Tests shorten it. */
  workerPauseMs?: number;
}) {
  const { db } = deps;
  const autoRun = deps.autoRun !== false;
  const clock = deps.clock ?? Date.now;
  const held = (job: JobRow) =>
    !!job.bulk_run_id && bulkHeld(db, job.project_id, job.bulk_run_id, clock());
  const selectedLimit = (job: JobRow, key: string) => {
    const workers: BulkWorker[] | null = job.workers_json ? JSON.parse(job.workers_json) : null;
    return workers ? (workers.find((w) => w.key === key)?.limit ?? 0) : Infinity;
  };
  const available = (job: JobRow, key: string) =>
    selectedLimit(job, key) > 0 &&
    (!job.bulk_run_id || !(JSON.parse(job.worker_retry)[key] > clock()));
  function coolingDown(job: JobRow) {
    if (!job.bulk_run_id || job.worker_retry === '{}') return false;
    const selected: BulkWorker[] | null = JSON.parse(job.workers_json ?? 'null');
    const keys = selected?.map((w) => w.key) ?? [
      ...(agyBridge() ? ['agy'] : []),
      ...(codexBridge() ? ['codex'] : []),
      ...[ownComputer, ...claudeContainers().map((c) => c.key)]
        .filter((k) => claudeCapacity(k) > 0)
        .map(workerName),
    ];
    return keys.length > 0 && keys.every((key) => !available(job, key));
  }
  let onBulkFinish: (() => void) | undefined;
  // One record for each Claude account, shared by its workers: a failed sign-in or limit affects
  // them all, and says nothing about the other accounts.
  const records = new Map<string, { failures: number; until: number; busySince: number; token: string }>();
  /** Checks each Claude account has from any project's job, for as long as a check takes. */
  const claudeTaken = new Map<string, number>();
  /** Bulk checks that go one by one, because a single bridge serves every project. */
  const soloTaken = { agy: 0, codex: 0 };
  const claudeRoom = (key: string, job: JobRow, local: number) =>
    local < selectedLimit(job, workerName(key)) &&
    available(job, workerName(key)) &&
    (claudeTaken.get(key) ?? 0) < claudeSlots(key) &&
    Date.now() >= recordOf(key).until;
  function recordOf(key: string) {
    let record = records.get(key);
    if (!record) records.set(key, (record = { failures: 0, until: 0, busySince: 0, token: '' }));
    // An account that came back starts clean.
    const token = claudeConnection(key);
    if (token && token !== record.token) Object.assign(record, { failures: 0, until: 0, busySince: 0, token });
    return record;
  }
  // A paused account still counts: the job waits for it instead of ending.
  const claudeWorks = () => [ownComputer, ...claudeContainers().map((helper) => helper.key)]
    .some((key) => claudeCapacity(key) > 0 && recordOf(key).failures < 6);
  /** Concurrent callers join the same project runner. */
  const inFlight = new Map<number, Promise<JobStep>>();
  /** Background loops per project, while autoRun is on. */
  const loops = new Map<number, Promise<void>>();

  const jobById = (id: number) =>
    db.prepare('SELECT * FROM qualification_jobs WHERE id=?').get(id) as JobRow | undefined;
  const runningJob = (projectId: number) =>
    db
      .prepare("SELECT * FROM qualification_jobs WHERE project_id=? AND status='RUNNING'")
      .get(projectId) as JobRow | undefined;
  // One server process owns the analysis pool. Reclaim interrupted work once at
  // startup, never when a running job is kicked again. DONE commits with the verdict.
  db.transaction(() => {
    db.exec("UPDATE qualification_job_items SET worker=NULL,claim_id=NULL WHERE claim_id IS NOT NULL");
    db.exec("UPDATE qualification_jobs SET current_lead_id=NULL WHERE status='RUNNING'");
  }).immediate();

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

  function start(
    project: Project,
    user: User,
    input: z.infer<typeof startSchema>,
    context?: CombinedSelection,
  ) {
    return createJob(project, user, input, context);
  }

  // Only the scheduler can supply a run. No HTTP request accepts these fields.
  function startBulk(
    project: Project,
    user: User,
    ids: number[],
    run: number,
    workers: BulkWorker[] | null,
    task: BulkTask = 'qualification',
  ) {
    if (
      user.role !== 'admin' ||
      bulkBlock(db, project.id, user.id) ||
      !db
        .prepare(
          `SELECT 1 FROM bulk_import_runs WHERE project_id=? AND id=? AND owner_id=?
        AND status IN ('carry','checking') AND finished_at IS NULL AND paused=0`,
        )
        .get(project.id, run, user.id)
    )
      throw new HttpError(409, 'This bulk import is no longer active.');
    return createJob(project, user, startSchema.parse({ scope: 'ids', lead_ids: ids }), undefined, {
      run,
      workers,
      task,
    });
  }

  function createJob(
    project: Project,
    user: User,
    input: z.infer<typeof startSchema>,
    context?: CombinedSelection,
    bulk?: { run: number; workers: BulkWorker[] | null; task: BulkTask },
  ) {
    if (project.archived_at)
      throw new HttpError(409, 'This project is archived. Restore it first.');
    if (projectWideScopes.includes(input.scope) && user.role !== 'admin')
      throw new HttpError(
        403,
        'Only an administrator can requalify leads across the project, because it spends AI credits on every one of them.',
      );
    const dna = bulk?.task === 'dna';
    // A DNA check reads the company's website. It does not use the training rules.
    if (!dna && (!project.active_version || project.revision !== project.trained_revision))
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
      let pricing: string;
      if (bulk) {
        if (dispatchContext(db, project.id, 'qualification').funding !== 'agy')
          throw new HttpError(
            409,
            'Configure subscription workers for this project before bulk checking.',
          );
        checkBatchSize(db, user, leads.length);
        const config = requireGenerationConfig(deps.resolveProjectAi(project.id));
        pricing = qualificationPricing(
          db,
          config,
          requireQualificationPrice(db, config, leads.length > 1),
        );
      } else pricing = confirm(project, user, target, input, leads.length, true);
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
      const at = bulk ? new Date(clock()).toISOString() : now();
      const jobId = Number(
        db
          .prepare(
            `INSERT INTO qualification_jobs (project_id,status,scope,training_version,training_revision,total,created_by_id,created_by,created_at,updated_at)
            VALUES (?,'RUNNING',?,?,?,?,?,?,?,?)`,
          )
          .run(
            project.id,
            input.scope,
            project.active_version ?? 0,
            project.trained_revision ?? 0,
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
      if (bulk) {
        // Worker rests and streaks span the 500-company batches of one import.
        const prior = db.prepare(`SELECT worker_retry,worker_failures FROM qualification_jobs
          WHERE project_id=? AND bulk_run_id=? ORDER BY id DESC LIMIT 1`)
          .get(project.id, bulk.run) as JobRow | undefined;
        db.prepare(`UPDATE qualification_jobs SET bulk_run_id=?,task=?,workers_json=?,worker_retry=?,worker_failures=?
          WHERE project_id=? AND id=?`).run(bulk.run, bulk.task, JSON.stringify(bulk.workers),
            prior?.worker_retry ?? '{}', prior?.worker_failures ?? '{}', project.id, jobId);
      }
      const insert = db.prepare(
        "INSERT INTO qualification_job_items (job_id,project_id,lead_id,status) VALUES (?,?,?,'PENDING')",
      );
      for (const leadId of leads) insert.run(jobId, project.id, leadId);
      audit(
        db,
        project.id,
        user.name,
        dna ? 'dna_job.started' : 'qualification_job.started',
        dna
          ? 'Running DNA checks on ' + plural(leads.length, 'company', 'companies') + '.'
          : 'Qualifying ' +
              plural(leads.length, 'lead') +
              ' (' +
              scopeLabels[input.scope] +
              ') on training v' +
              project.active_version +
              '.',
      );
      return jobId;
    });
    if (!bulk) kick(project.id);
    return id;
  }

  /** The one-line account used for the audit trail and the project update. */
  function summary(job: JobRow, status: 'DONE' | 'STOPPED', reason: string) {
    if (job.task === 'dna')
      return (
        'DNA checks ' +
        (status === 'DONE' ? 'finished' : 'stopped') +
        ': ' +
        plural(job.done, 'company', 'companies') +
        ' done' +
        (job.failed ? ', ' + job.failed + ' failed' : '') +
        '.' +
        (reason ? ' ' + reason : '')
      );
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
      const at = job.bulk_run_id ? new Date(clock()).toISOString() : now();
      db.prepare(
        'UPDATE qualification_jobs SET status=?,last_error=?,current_lead_id=NULL,finished_at=?,updated_at=? WHERE id=?',
      ).run(status, reason, at, at, job.id);
      const line = summary(job, status, reason);
      audit(
        db,
        job.project_id,
        job.stop_requested_by || job.created_by,
        (job.task === 'dna' ? 'dna_job.' : 'qualification_job.') +
          (status === 'DONE' ? 'finished' : 'stopped'),
        line,
      );
      notifyProject(db, job.project_id, 'qualification_job', line);
      if (job.bulk_run_id && autoRun) setImmediate(() => onBulkFinish?.());
    })();
  }

  /** Why a running job must not take its next lead, or '' when it may. */
  function haltReason(job: JobRow) {
    if (job.bulk_run_id) {
      const reason = bulkBlock(db, job.project_id, job.created_by_id);
      if (reason) return reason;
    }
    if (job.stop_requested_by) return 'Stopped by ' + job.stop_requested_by + '.';
    if (job.last_error) return job.last_error;
    if (job.codex_since && job.codex_unavailable && !(job.bulk_run_id && claudeWorks())) return 'Both agy and Codex are unavailable.';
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
      job.task !== 'dna' &&
      (!project ||
        project.active_version !== job.training_version ||
        project.trained_revision !== job.training_revision ||
        project.revision !== project.trained_revision)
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
      (job.bulk_run_id ? projectForWork : deps.getProject)(db, job.project_id, starter);
    } catch {
      return job.created_by + ' no longer has access to this project.';
    }
    return '';
  }

  /** Losing the claim must roll back the verdict in the caller's transaction. */
  function settle(
    job: JobRow,
    item: Claim,
    status: 'DONE' | 'FAILED' | 'SKIPPED',
    detail: { decision?: Decision; error?: string; systemic?: boolean } = {},
  ) {
    db.transaction(() => {
      const changed = db
        .prepare(
          `UPDATE qualification_job_items SET status=?,decision=?,error=?,updated_at=?,claim_id=NULL,worker=NULL
           WHERE project_id=? AND job_id=? AND id=? AND claim_id=? AND status='PENDING'`,
        )
        .run(
          status,
          detail.decision ?? null,
          detail.error ?? '',
          job.bulk_run_id ? new Date(clock()).toISOString() : now(),
          job.project_id,
          job.id,
          item.id,
          item.claim_id,
        );
      if (!changed.changes) throw new AiUnavailable('cancelled');
      const counter = status === 'DONE' ? 'done' : status === 'FAILED' ? 'failed' : 'skipped';
      // A success or an ordinary failure breaks a run of provider failures; a skip says nothing.
      const streak =
        status === 'SKIPPED' ? 'failure_streak' : detail.systemic ? 'failure_streak+1' : '0';
      db.prepare(
        `UPDATE qualification_jobs SET ${counter}=${counter}+1,failure_streak=${streak},updated_at=? WHERE id=?`,
      ).run(now(), job.id);
      // Latch the third failure before a sibling's success can reset the streak.
      if (detail.systemic) {
        const current = jobById(job.id)!;
        if (current.failure_streak >= SYSTEMIC_LIMIT) stopAfterClaims(current, haltReason(current));
      }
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
    if (job.task === 'dna')
      return !!db.prepare('SELECT 1 FROM dna_runs WHERE project_id=? AND lead_id=? LIMIT 1')
        .get(job.project_id, lead.id);
    if (job.bulk_run_id) return lead.latest_run_id !== null;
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

  // Only availability failures return the company untouched. Ordering claims
  // by attempts puts retries behind fresh companies for any selected worker.
  const bulkFailure = db.transaction((job: JobRow, item: Claim, key: string, error: unknown) => {
    const unavailable = error instanceof ProviderBusy || (error instanceof AiUnavailable &&
      (error.code.startsWith('quota_') || ['busy', 'signed_out', 'unreachable'].includes(error.code)));
    const failures: Record<string, number[]> = JSON.parse(job.worker_failures);
    const streak = failures[key] ?? [];
    if (!unavailable) {
      const reason = shortReason(error);
      db.prepare(`UPDATE qualification_job_items SET attempts=attempts+1,error=?,updated_at=?
        WHERE project_id=? AND job_id=? AND id=? AND claim_id=?`)
        .run(reason, new Date(clock()).toISOString(), job.project_id, job.id, item.id, item.claim_id);
      if (item.attempts >= 2) settle(job, item, 'FAILED', { error: reason });
      if (!streak.includes(item.lead_id)) streak.push(item.lead_id);
    }
    const rest = unavailable || streak.length >= 5;
    failures[key] = rest ? [] : streak;
    const retry = JSON.parse(job.worker_retry);
    if (rest) retry[key] = clock() + 600_000;
    db.prepare('UPDATE qualification_jobs SET worker_retry=?,worker_failures=? WHERE project_id=? AND id=?')
      .run(JSON.stringify(retry), JSON.stringify(failures), job.project_id, job.id);
    return rest ? 'pause' as const : undefined;
  });

  async function processItem(
    job: JobRow,
    item: Claim,
    token: JobToken,
    lane?: Lane,
  ) {
    const computer = recordOf(token.helper ?? ownComputer);
    const connection = computer.token;
    const lead = db
      .prepare(
        'SELECT id,name,archived_at,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE id=? AND project_id=?',
      )
      .get(item.lead_id, job.project_id) as LeadState | undefined;
    if (!lead) return settle(job, item, 'SKIPPED', { error: 'The lead was removed.' });
    if (lead.archived_at)
      return settle(job, item, 'SKIPPED', { error: 'Archived after the job started.' });
    if (alreadyCurrent(job, lead))
      return settle(job, item, 'SKIPPED', {
        error: job.task === 'dna'
          ? 'Already has a DNA check.'
          : 'Already qualified on training v' + job.training_version + '.',
      });
    try {
      // Read again for every lead: the project row carries the revision qualifyLead checks.
      const starter = db
        .prepare('SELECT id,username,name,role FROM accounts WHERE id=?')
        .get(job.created_by_id) as User;
      const project = (job.bulk_run_id ? projectForWork : deps.getProject)(db, job.project_id, starter);
      const ctx = dispatchContext(db, project.id, 'qualification', token);
      if (ctx.fingerprint !== job.route_fingerprint) throw new AiUnavailable('settings_changed');
      const succeeded = () =>
        db.prepare(`UPDATE qualification_jobs SET worker_failures=json_remove(worker_failures,?)
          WHERE project_id=? AND id=?`).run('$.' + workerOf(token), job.project_id, job.id);
      const qualify = () =>
        withDispatch(ctx, async () => {
          if (job.task === 'dna') {
            await deps.runDna(project, lead.id, starter);
            settle(job, item, 'DONE');
            succeeded();
            return;
          }
          await deps.qualifyLead(
            project, lead.id, job.created_by, starter, job.pricing ?? undefined,
            (decision) => {
              settle(job, item, 'DONE', { decision });
              if (!job.bulk_run_id) return;
              if (decision === 'NOT_A_TARGET')
                db.prepare(`UPDATE qualification_job_items SET bulk_partner=EXISTS (
                  SELECT 1 FROM leads WHERE project_id=? AND id=? AND partner_run_id=latest_run_id)
                  WHERE project_id=? AND job_id=? AND id=?`)
                  .run(job.project_id, lead.id, job.project_id, job.id, item.id);
              succeeded();
            },
          );
        });
      await tracedJob(
        db,
        {
          project: job.project_id,
          lead: lead.id,
          name: job.task,
          parent: job.parent_trace_id ?? null,
        },
        job.total === 1 ? () => runSingleCheck(db, starter.id, qualify, true) : qualify,
      );
      if (token.engine === 'claude') computer.failures = computer.busySince = 0;
      if (token.engine) countResult(db, workerOf(token), 'done');
      if (lane) lane.busySince = 0;
    } catch (error) {
      if (!db.open || token.cancelled || !token.running()) return;
      token.cancel();
      // Being full, signed out or at a limit is not a failed company.
      if (token.engine && !(error instanceof AiUnavailable && !['agy_failed', 'timeout'].includes(error.code)))
        countResult(db, workerOf(token), 'failed');
      const current = jobById(job.id)!;
      const halt = haltReason(current);
      if (job.bulk_run_id && token.engine) {
        if (isBusy(error)) return 'wait' as const;
        if (halt || error instanceof QualificationStop || (error instanceof AiUnavailable &&
            ['cancelled', 'settings_changed', 'not_allowed', 'no_project_key'].includes(error.code))) {
          stopAfterClaims(current, halt || (error as Error).message);
          return;
        }
        return bulkFailure.immediate(current, item, workerOf(token), error);
      }
      if (token.engine === 'claude' && (lostComputer(error) || badAnswer(error))) {
        // The computer went offline or refused. Only this server saves verdicts, so the company can
        // safely go to any worker. It goes behind the others, and is not passed around for ever.
        // Being offline or out of quota says nothing about the company, so it is not counted. Nor
        // do several failures in a row: then the computer is the problem.
        const pause = deps.workerPauseMs ?? 60_000;
        // Requests cut off with an earlier connection say nothing about the new one.
        recordOf(token.helper ?? ownComputer);
        if (connection !== computer.token) return;
        // A slot can take a moment to clear. That is not a fault, unless it never clears.
        if (error instanceof AiUnavailable && error.code === 'busy') {
          computer.busySince ||= Date.now();
          if (Date.now() - computer.busySince < (deps.busyPatienceMs ?? BUSY_PATIENCE_MS))
            return 'pause' as const;
        } else computer.busySince = 0;
        if (error instanceof AiUnavailable && !['agy_failed', 'timeout'].includes(error.code)) {
          computer.failures++;
          const long = ['quota_exhausted', 'signed_out'].includes(error.code);
          computer.until = Date.now() + pause * (long ? 10 : 1);
          return 'pause' as const;
        }
        if (++computer.failures >= 3) {
          computer.until = Date.now() + pause;
          return 'pause' as const;
        }
        if (item.attempts >= 4) return settle(job, item, 'FAILED', { error: shortReason(error) });
        db.prepare(`UPDATE qualification_job_items SET attempts=attempts+1,updated_at=?
          WHERE project_id=? AND job_id=? AND id=? AND claim_id=?`)
          .run(now(), job.project_id, job.id, item.id, item.claim_id);
        return;
      }
      // People's checks go first and the bridge pauses now and then to clean up, so a full bridge
      // is not a broken one. Give the company back and keep the worker, but not for ever.
      if (lane && error instanceof AiUnavailable && error.code === 'busy' && canSwitchBridge(error)) {
        lane.busySince ||= Date.now();
        if (Date.now() - lane.busySince < (deps.busyPatienceMs ?? BUSY_PATIENCE_MS))
          return 'wait' as const;
      }
      if (token.engine && canSwitchBridge(error)) {
        // Only the other worker can retry this item. Persist the switch before releasing it.
        if (token.engine === 'agy') token.handover!.record();
        else
          db.prepare('UPDATE qualification_jobs SET codex_unavailable=1 WHERE project_id=? AND id=?')
            .run(job.project_id, job.id);
        return;
      }
      if (error instanceof ProviderBusy && !halt) {
        db.prepare('UPDATE qualification_jobs SET provider_reset_at=?,updated_at=? WHERE project_id=? AND id=?')
          .run(error.reset, now(), job.project_id, job.id);
        return 'wait' as const;
      }
      if (error instanceof AiUnavailable || error instanceof QualificationStop) {
        stopAfterClaims(current, halt || error.message);
        return;
      }
      if (isBusy(error) || halt.startsWith('Training changed'))
        return isBusy(error) ? ('wait' as const) : undefined;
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
          `UPDATE qualification_job_items SET attempts=attempts+1,error=?,updated_at=?
           WHERE project_id=? AND job_id=? AND id=? AND claim_id=?`,
        ).run(shortReason(error) + ' Trying once more.', now(), job.project_id, job.id, item.id, item.claim_id);
        console.error(
          '[qualification] Lead ' + lead.id + ' will be tried again: ' + shortReason(error),
        );
        return;
      }
      settle(job, item, 'FAILED', { error: shortReason(error), systemic: isSystemic(error) });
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
        const job = db.open && jobById(jobId);
        // A recorded limit or failure only ends new claims: a check already admitted may finish.
        // So may one on a bridge that has just failed another company.
        const reason = !job || job.status !== 'RUNNING'
          ? 'Stopped.'
          : haltReason({
              ...job,
              last_error: '',
              codex_unavailable: bridgeClaims(jobId) ? 0 : job.codex_unavailable,
            });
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

  /** Checks this job has on the bridges and Claude accounts now. */
  const bridgeClaims = (jobId: number) =>
    count(`SELECT COUNT(*) n FROM qualification_job_items
      WHERE worker<>'serial' AND job_id=?`, jobId);

  function stopAfterClaims(job: JobRow, reason: string) {
    db.prepare("UPDATE qualification_jobs SET last_error=? WHERE project_id=? AND id=? AND last_error=''")
      .run(reason, job.project_id, job.id);
  }

  // Serialize selection with assignment. A claimed item stays PENDING for counts
  // and restart, but neither worker can select it until its owner releases it.
  const claim = db.transaction((job: JobRow, worker: Worker, key:string) => {
    const current = runningJob(job.project_id);
    if (!current || current.id !== job.id || held(current)) return;
    // A worker that is resting comes back to this job; one that was not chosen never joins it.
    if (!available(current, key))
      return current.bulk_run_id && selectedLimit(current, key) > 0 ? 'wait' : undefined;
    if (haltReason(current) || qualificationStopReason(db, job.project_id)) return;
    if (current.provider_reset_at && current.provider_reset_at > Date.now()) return 'wait';
    if (worker === 'agy' && current.codex_since) return;
    if (worker === 'codex' && current.codex_unavailable) return;
    // Outside bulk import Codex is only the backup: it starts once agy has given up in this job.
    if (worker === 'codex' && !current.bulk_run_id && !current.codex_since && bulkSlots('agy') > 0) return 'wait';
    // The bridge's slots are shared by every project's job. Take the first free name.
    let name: string | undefined = worker;
    if (worker === 'agy' || worker === 'codex') {
      const taken = new Set(db.prepare(`SELECT worker FROM qualification_job_items
        WHERE worker NOT IN ('serial','claude')`).pluck().all());
      // Count them: after a Manager lowers the number, checks above it finish first.
      const lanes = laneNames(worker), busy = lanes.filter((lane) => taken.has(lane)).length;
      const local = job.workers_json
        ? count(
            'SELECT COUNT(*) n FROM qualification_job_items WHERE project_id=? AND job_id=? AND (worker=? OR worker LIKE ?)',
            job.project_id,
            job.id,
            worker,
            worker + ':%',
          )
        : 0;
      if (busy < bulkSlots(worker) && local < selectedLimit(current, key))
        name = lanes.find((lane) => !taken.has(lane));
      else name = undefined;
      if (!name) return 'wait';
    }
    const item = db.prepare(`
      UPDATE qualification_job_items SET claim_id=?,worker=?
      WHERE id=(SELECT id FROM qualification_job_items
        WHERE project_id=? AND job_id=? AND status='PENDING' AND claim_id IS NULL
        ORDER BY attempts,id LIMIT 1)
      RETURNING id,lead_id,attempts,claim_id
    `).get(randomUUID(), name, job.project_id, job.id) as Claim | undefined;
    if (item)
      db.prepare(`UPDATE qualification_jobs SET provider_reset_at=NULL,
        current_lead_id=COALESCE(current_lead_id,?),updated_at=? WHERE project_id=? AND id=?`)
        .run(item.lead_id, now(), job.project_id, job.id);
    return item;
  });

  const release = db.transaction((job: JobRow, item: Claim) => {
    db.prepare(`UPDATE qualification_job_items SET worker=NULL,claim_id=NULL
      WHERE project_id=? AND job_id=? AND id=? AND claim_id=?`)
      .run(job.project_id, job.id, item.id, item.claim_id);
    db.prepare(`UPDATE qualification_jobs SET current_lead_id=(
      SELECT lead_id FROM qualification_job_items WHERE project_id=? AND job_id=?
        AND claim_id IS NOT NULL ORDER BY id LIMIT 1
    ),updated_at=? WHERE project_id=? AND id=?`)
      .run(job.project_id, job.id, now(), job.project_id, job.id);
  });

  /** Serial routes take one step. Independent bridge workers refill as each finishes. */
  async function advance(projectId: number): Promise<JobStep> {
    const job = runningJob(projectId);
    if (!job) return 'idle';
    // Only a job that shares its work ever sets these, and only Claude can still help it.
    const last = !!job.codex_since && !!job.codex_unavailable;
    if (last && job.bulk_run_id && !claudeSlotsReady()) {
      await learnClaudeSlots();
      if (!db.open) return 'finished';
    }
    const halt = haltReason(job) || qualificationStopReason(db, projectId);
    if (halt) {
      finish(job.id, 'STOPPED', halt);
      return 'finished';
    }
    if (
      held(job) ||
      coolingDown(job) ||
      (job.provider_reset_at && job.provider_reset_at > Date.now())
    )
      return 'wait';
    // A job has one pass at a time, so a claim from before this one was never given back.
    db.prepare(`UPDATE qualification_job_items SET worker=NULL,claim_id=NULL
      WHERE project_id=? AND job_id=? AND status='PENDING' AND claim_id IS NOT NULL`).run(projectId, job.id);
    const agy = agyBridge();
    const codex = codexBridge();
    // Dispatch validates the project's grant and source. Never infer access from
    // bridge configuration alone or run two workers against the same origin.
    const parallel =
      (job.total > 1 || !!job.bulk_run_id) &&
      agy &&
      codex &&
      agy.origin !== codex.origin &&
      dispatchContext(db, projectId, 'qualification').funding === 'agy';
    // With one bridge, or two names for the same one, a job takes its companies one by one. A pause
    // and the number of checks still hold, and every project's job counts.
    const only = parallel
      ? null
      : agy && available(job, 'agy') && (!job.bulk_run_id || !workerPaused('agy'))
        ? 'agy'
        : codex && available(job, 'codex') && (!job.bulk_run_id || !workerPaused('codex'))
          ? 'codex'
          : null;
    let soloHelper: string | undefined;
    if (job.bulk_run_id && !parallel && !only) {
      if (!claudeSlotsReady()) await learnClaudeSlots();
      if (!db.open) return 'finished';
      soloHelper = [ownComputer, ...claudeContainers().map((c) => c.key)].find((key) =>
        claudeRoom(key, job, 0),
      );
      if (!soloHelper) return 'wait';
    }
    const solo =
      (job.total > 1 || !!job.bulk_run_id) &&
      only &&
      dispatchContext(db, projectId, 'qualification').funding === 'agy'
        ? only
        : null;
    if (solo) {
      if (workerPaused(solo) || soloTaken[solo] >= bulkSlots(solo)) {
        void learnBridgeSlots((agy ?? codex)!);
        return 'wait';
      }
    }
    if (parallel && job.bulk_run_id && !last && !claudeSlotsReady()) {
      await learnClaudeSlots();
      if (!db.open) return 'finished';
    }
    // As many workers as a bridge can ever have slots. Those above its present count wait, so a
    // bridge that changes its count, or answers late, is used fully without a new job.
    const workers: Worker[] = parallel
      ? Array.from({ length: 2 * maxBridgeSlots }, (_, i) => (i % 2 ? 'codex' : 'agy'))
      : [soloHelper ? 'claude' : 'serial'];
    const localClaude = new Map<string, number>();
    const room = (key: string, current: JobRow) =>
      claudeRoom(key, current, localClaude.get(key) ?? 0);
    const lanes: Partial<Record<Worker, Lane>> = { agy: { busySince: 0 }, codex: { busySince: 0 } };
    // Claude accounts may connect, drop out or be added during a job, so each is looked at until the end.
    // Claude accounts only help a bulk import that chose them.
    const helpers = parallel && job.bulk_run_id ? new Set([
      ownComputer,
      ...Array.from({ length: maxClaudeContainers }, (_, i) => containerUrl(i + 1)),
      ...claudeContainers().map((helper) => helper.key),
    ]) : [];
    if (solo) soloTaken[solo]++;
    if (soloHelper) claudeTaken.set(soloHelper, (claudeTaken.get(soloHelper) ?? 0) + 1);
    const active = new Map<Claim, JobToken>();
    let stopping = false;
    let wait = false;
    // A bulk pass in which nobody has work ends for everyone at once. A worker that left alone would
    // be missing for as long as the others go on, for example after a Manager resumes them.
    let closing = false;

    // Many workers start or finish together, and claiming is synchronous. One claims at a time, with
    // people's requests served in between, and every worker gets its turn.
    let line = Promise.resolve();
    const turn = () => (line = line.then(() => new Promise<void>((resolve) => { setImmediate(resolve); })));
    const run = async (worker: Worker, helper?: string): Promise<'none' | 'pause' | 'wait' | void> => {
      do {
        if (parallel) {
          await turn();
          if (stopping || !db.open) return;
          if (closing) return 'wait';
          // While this worker stood in line the account may have reached its limit, or a Manager may
          // have lowered the number. Everyone in line is counted, so those above it leave.
          if (helper && ((claudeTaken.get(helper) ?? 0) > claudeSlots(helper) || Date.now() < recordOf(helper).until)) return 'pause';
        }
        const item = claim.immediate(job, worker, helper ? workerName(helper) : solo || worker);
        if (!item) return 'none';
        if (item === 'wait') return item;
        const token = jobToken(
          Infinity,
          () =>
            db.open &&
            (!job.bulk_run_id || !bulkBlock(db, projectId, job.created_by_id)) &&
            !!db
              .prepare(
                `
          SELECT 1 FROM qualification_job_items i JOIN qualification_jobs j ON j.id=i.job_id
          WHERE i.project_id=? AND i.job_id=? AND i.id=? AND i.lead_id=? AND i.claim_id=?
            AND i.status='PENDING' AND j.status='RUNNING'
        `,
              )
              .get(projectId, job.id, item.id, item.lead_id, item.claim_id),
        );
        if (worker !== 'serial') token.engine = worker;
        else if (job.bulk_run_id && solo) token.engine = solo;
        token.helper = helper;
        token.handover = {
          done: !!job.codex_since,
          record() {
            this.done = true;
            if (db.open)
              db.prepare(
                'UPDATE qualification_jobs SET codex_since=COALESCE(codex_since,?) WHERE project_id=? AND id=?',
              ).run(now(), projectId, job.id);
          },
        };
        active.set(item, token);
        try {
          const step = await processItem(job, item, token, parallel ? lanes[worker] : undefined);
          if (step) return step;
        } finally {
          if (active.delete(item) && db.open) release.immediate(job, item);
          // Never wake on a returned company: workers waiting for a slot would wake each other.
          // A bridge that is out, or a limit, is news to them once.
          if (!unclaimed() || changed()) wake();
        }
        if (worker === 'claude') return;
      } while (parallel && !stopping && db.open);
    };
    // Resting workers wake at once when there is nothing left to wait for.
    const resting = new Set<() => void>();
    const wake = () => { for (const resume of resting) resume(); };
    const limits = (row = jobById(job.id)) =>
      [row?.status, row?.codex_since, row?.codex_unavailable, row?.last_error].join();
    let seen = limits(job);
    const changed = () => {
      const before = seen;
      seen = db.open ? limits() : '';
      return seen !== before;
    };
    const rest = (ms: number) => new Promise<void>((resolve) => {
      const resume = () => {
        clearTimeout(timer);
        resting.delete(resume);
        resolve();
      };
      const timer = setTimeout(resume, ms).unref();
      resting.add(resume);
    });
    let others = workers.length;
    const work = async (worker: Worker) => {
      try {
        // A busy slot clears in seconds. In a shared job the other workers may run for days, so
        // this one waits here instead of sitting out until they finish.
        let quiet = false;
        for (;;) {
          const step = await run(worker, soloHelper);
          if (step !== 'wait' && !(step === 'pause' && parallel && job.bulk_run_id)) break;
          // Others may be about to start, so an idle pass is looked at twice. A Claude account that
          // is taking a company, or has a free slot, is only between two of them.
          const current = jobById(job.id) ?? job;
          const idle = !!job.bulk_run_id && !active.size &&
            ![...helpers].some((key) => localClaude.get(key) || room(key, current));
          if (idle && quiet) closing = true;
          if (!parallel || closing) {
            wait = true;
            wake();
            return;
          }
          quiet = idle;
          await rest(deps.workerPollMs ?? RETRY_MS);
          if (stopping || !unclaimed()) return;
        }
      } finally {
        others--;
        wake();
      }
    };
    const unclaimed = () => db.open && !!db.prepare(`SELECT 1 FROM qualification_job_items
      WHERE project_id=? AND job_id=? AND status='PENDING' AND claim_id IS NULL LIMIT 1`)
      .get(projectId, job.id);
    const unfinished = () => db.open && !!db.prepare(`SELECT 1 FROM qualification_job_items
      WHERE project_id=? AND job_id=? AND status='PENDING' LIMIT 1`).get(projectId, job.id);
    /** Keeps one Claude account busy: starts a check in every free slot, and looks again now and then. */
    const assist = async (key: string) => {
      const going = new Set<Promise<void>>();
      let failure: { error: unknown } | undefined;
      const fill = async () => {
        while (!stopping && unclaimed() && room(key, jobById(job.id) ?? job)) {
          localClaude.set(key, (localClaude.get(key) ?? 0) + 1);
          claudeTaken.set(key, (claudeTaken.get(key) ?? 0) + 1);
          let step;
          try {
            step = await run('claude', key);
          } finally {
            claudeTaken.set(key, claudeTaken.get(key)! - 1);
            localClaude.set(key, localClaude.get(key)! - 1);
          }
          if (step) return;
        }
      };
      try {
        // A company in progress may still come back, and the bridges may be paused.
        while (!stopping && !failure && unfinished()) {
          const current = jobById(job.id);
          if (
            !current ||
            held(current) ||
            haltReason(current) ||
            qualificationStopReason(db, projectId)
          )
            break;
          if (closing) {
            wait = true;
            break;
          }
          let started = false;
          while (!closing && unclaimed() && room(key, current)) {
            started = true;
            const check = fill()
              .catch((error) => {
                failure ??= { error };
                wake();
              })
              .finally(() => going.delete(check));
            going.add(check);
          }
          // Nobody is working on this job now: end the pass, so its state is reviewed and agy and
          // Codex can take what was given back.
          if (!started && !others && !active.size) {
            wait = true;
            break;
          }
          await rest(deps.workerPollMs ?? RETRY_MS);
        }
      } finally {
        await Promise.all(going);
      }
      // Reported once the other checks are done, so the job is tried again like after any other error.
      if (failure) throw failure.error;
    };

    const learning = new AbortController();
    const learn = async () => {
      if (!parallel) return;
      const before = bridgeSlots(agy) + bridgeSlots(codex);
      await Promise.all([
        ...[agy, codex].map((route) => learnBridgeSlots(route, learning.signal)),
        learnClaudeSlots(learning.signal),
      ]);
      if (!stopping && bridgeSlots(agy) + bridgeSlots(codex) > before) wake();
    };
    const learner = setInterval(learn, SLOT_CHECK_MS).unref();
    void learn();

    const watch = watchForHalt(job.id);
    const workDone = Promise.all([
      ...workers.map(work),
      // One that is resting now joins when its rest ends, so it is looked at from the start.
      ...[...helpers].filter((key) => selectedLimit(job, workerName(key)) > 0).map(assist),
    ]).then(() => '');
    let reason = '';
    try {
      reason = await Promise.race([workDone, watch.halted]);
      if (reason) {
        stopping = true;
        wake();
        // All claims get the same grace period, even if one finishes immediately.
        const finished = await Promise.race([
          workDone.then(() => true),
          new Promise<false>((resolve) => {
            setTimeout(() => resolve(false), deps.stopGraceMs ?? 30_000).unref();
          }),
        ]);
        if (!finished)
          reason += active.size === 1
            ? ' The lead in progress stopped responding and was left for a later job.'
            : ' Unfinished checks were left for a later job.';
      }
    } finally {
      if (solo) soloTaken[solo]--;
      if (soloHelper) claudeTaken.set(soloHelper, claudeTaken.get(soloHelper)! - 1);
      watch.cancel();
      clearInterval(learner);
      learning.abort();
      stopping = true;
      wake();
      for (const [item, token] of active) {
        token.cancel();
        if (db.open) release.immediate(job, item);
      }
      active.clear();
    }
    if (!db.open) return 'finished';
    const after = jobById(job.id);
    if (!after || after.status !== 'RUNNING') return 'finished';
    reason ||= haltReason(after) || qualificationStopReason(db, projectId);
    if (reason) {
      finish(after.id, 'STOPPED', reason);
      return 'finished';
    }
    const pending = db.prepare(
      "SELECT 1 FROM qualification_job_items WHERE project_id=? AND job_id=? AND status='PENDING'",
    ).get(projectId, job.id);
    if (!pending) {
      finish(after.id, 'DONE', '');
      return 'finished';
    }
    // A worker may have run out of work just before its sibling returned an item.
    if (
      job.bulk_run_id &&
      (after.worker_retry !== job.worker_retry ||
        (parallel && !available(after, 'agy') && !available(after, 'codex')))
    )
      return 'wait';
    return wait || held(after) ? 'wait' : 'next';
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
    const current = db.prepare(`
      SELECT l.id,l.name FROM qualification_job_items i
      JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
      WHERE i.project_id=? AND i.job_id=? AND i.claim_id IS NOT NULL ORDER BY i.id
    `).all(job.project_id, job.id) as Array<{ id: number; name: string }>;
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
      task: job.task,
      training_version: job.training_version,
      total: job.done + job.failed + job.skipped + pending,
      done: job.done,
      failed: job.failed,
      skipped: job.skipped,
      current_lead: current[0] ?? null,
      current_leads: current,
      created_by: job.created_by,
      created_at: job.created_at,
      updated_at: job.updated_at,
      finished_at: job.finished_at,
      stopping: job.status === 'RUNNING' && Boolean(job.stop_requested_by || job.last_error),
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
        .prepare("SELECT * FROM qualification_jobs WHERE project_id=? AND task='qualification' ORDER BY id DESC LIMIT 1")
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

  /** Bulk checks each worker has now, and the companies no worker has taken yet. */
  function workerLoad() {
    const active: Record<string, number> = {};
    const add = (worker: string) => { active[worker] = (active[worker] ?? 0) + 1; };
    for (const lane of db.prepare(`SELECT worker FROM qualification_job_items
      WHERE worker NOT IN ('serial','claude')`).pluck().all() as string[]) add(lane.split(':')[0]);
    for (const [key, running] of Object.entries(soloTaken)) if (running) active[key] = (active[key] ?? 0) + running;
    for (const [key, running] of claudeTaken) if (running) active[workerName(key)] = running;
    const waiting = count(`SELECT COUNT(*) n FROM qualification_job_items i
      JOIN qualification_jobs j ON j.id=i.job_id
      WHERE j.status='RUNNING' AND i.status='PENDING' AND i.claim_id IS NULL`);
    return { active, waiting, resting: (key: string) => Date.now() < recordOf(key).until };
  }

  function stopBulk(project: number, run: number, reason: string, drain: boolean) {
    const job = runningJob(project);
    if (!job || job.bulk_run_id !== run) return;
    if (drain && inFlight.has(project)) return;
    finish(job.id, 'STOPPED', reason);
  }
  return {
    install,
    start,
    startBulk,
    stopBulk,
    kick,
    onBulkFinish(callback: () => void) {
      onBulkFinish = callback;
    },
    confirm: preflight,
    runNext,
    drain,
    resume,
    idle,
    workerLoad,
  };
}
