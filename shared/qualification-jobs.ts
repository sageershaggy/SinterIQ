import type { Decision } from './types';

/**
 * A project's qualification job (server/qualification-jobs.ts): one server-side pass that runs
 * the ordinary single-lead qualification over a set of leads on the training
 * version that was live when it started.
 *
 * - stale: leads whose result is from older training or an older version of the record
 *   ("Requalification needed").
 * - raw: leads never analysed.
 * - stale_and_raw: both.
 * - all: every lead, for when the rules themselves changed and every verdict should be redone —
 *   except leads already Qualified on the current training, unless include_qualified is set.
 * - ids: an explicit list, e.g. the leads an import has just added.
 *
 * Archived leads are never included. Every scope but 'ids' spends AI credits across the whole
 * project, so only an administrator can start one.
 */
export const qualificationJobScopes = ['stale', 'raw', 'stale_and_raw', 'all', 'ids'] as const;
export type QualificationJobScope = (typeof qualificationJobScopes)[number];
export const projectWideScopes: readonly QualificationJobScope[] = [
  'stale',
  'raw',
  'stale_and_raw',
  'all',
];
/** The most leads one 'ids' job takes, the same cap as the other bulk lead actions. */
export const maxJobLeadIds = 500;

export const qualificationJobBusy = 'Another run is in progress; try again when it ends';

export function missingQualificationPrice(model: string) {
  return `No price is set for model ${model}. Add it in Settings → AI cost before running a bulk check.`;
}

export interface QualificationLimits {
  email_code_required: boolean;
  bda_batch_size: number;
  bda_hourly_cap: number;
  monthly_limit_usd: number | null;
}

export interface QualificationConfirmation {
  confirmation_token?: string;
  verification_code?: string;
}

export interface QualificationEstimate {
  count: number;
  code_required: boolean;
  confirmation_token: string;
  model: string;
  tokens: number;
  cost_usd: number | null;
  remaining_usd: number | null;
  batch_limit: number | null;
}

export type BulkTask = 'qualification' | 'dna';
/** 'repair' reads the website again, writes Company DNA again and then scores, for named companies. */
export type JobTask = BulkTask | 'repair';
export type QualificationJobStatus = 'RUNNING' | 'STOPPED' | 'DONE';

export interface QualificationJob {
  id: number;
  project_id: number;
  status: QualificationJobStatus;
  scope: QualificationJobScope;
  /** A bulk import runs DNA checks through the same workers. */
  task: JobTask;
  /** The training version every lead in this job is qualified against. */
  training_version: number;
  /** Leads still in the job: processed plus those waiting. */
  total: number;
  done: number;
  failed: number;
  /** Already current when their turn came, archived meanwhile, or otherwise not run. */
  skipped: number;
  /** The lead being qualified right now, if any. */
  current_lead: { id: number; name: string } | null;
  current_leads?: Array<{ id: number; name: string }>;
  created_by: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  /** Stop lets checks in progress finish. */
  stopping: boolean;
  /** Why it stopped (who stopped it, a training change, repeated provider failures). */
  stop_reason: string;
  provider_reset_at?: number;
  /** Decisions reached by this job's own runs. */
  outcomes: Record<Decision, number>;
  /** The first few leads that failed, with a short reason (never a raw provider error). */
  failures: Array<{ lead_id: number; lead_name: string; error: string }>;
  /** The viewer started it or is an administrator. */
  can_stop: boolean;
}

export function currentChecks(job: QualificationJob) {
  const leads = job.current_leads ?? (job.current_lead ? [job.current_lead] : []);
  const names = leads.slice(0, 2).map((lead) => lead.name);
  const verb = job.task === 'dna' ? 'Reading ' : 'Checking ';
  if (leads.length > 2) return verb + names.join(', ') + ' and ' + (leads.length - 2) + ' more';
  return names.length ? verb + names.join(' and ') : '';
}

/** A job as the header's "Analysis running" indicator lists it, with the project it runs in. */
export interface RunningAnalysisJob extends QualificationJob {
  project_name: string;
  /** The viewer started it. */
  mine: boolean;
}
/**
 * GET /api/analysis/running: qualification jobs in every project the viewer can reach (an
 * administrator's every project, a researcher's assigned ones), never anyone else's.
 */
export interface RunningAnalyses {
  /** Jobs running now, newest first. */
  running: RunningAnalysisJob[];
  /** Jobs that ended within the last recentAnalysisMinutes, for the "finished/stopped" summary. */
  recent: RunningAnalysisJob[];
}
export const recentAnalysisMinutes = 30;

/** GET /api/projects/:projectId/qualification-jobs/current */
export interface QualificationJobState {
  /** The running job, or else the most recent finished one; null before the first. */
  job: QualificationJob | null;
  /**
   * Non-archived leads in each state, as the start dialog offers them. `qualified` are current
   * and Qualified on this training: 'all' leaves them out unless include_qualified is set.
   */
  counts: { requalify: number; raw: number; total: number; qualified: number };
  /** The published training is current, so a job could start now. */
  ready: boolean;
  training_version: number | null;
  /** The viewer is an administrator, who alone may start a project-wide job. */
  can_start_project_wide: boolean;
}
