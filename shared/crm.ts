import {
  defaultStage,
  stageLabels,
  stages,
  type Stage,
  type StageChange,
} from './stages';

/**
 * The CRM layer on a company: its stage (newest row in lead_status_events) and team comments.
 * Neither is research. Changing either never touches the qualification, the fit score, the
 * decision or the lead revision, so a stage move or a comment can never make a result go stale.
 *
 * `pipelineStatuses`, `pipelineStatusLabels`, `defaultPipelineStatus`, `PipelineStatus` and
 * `PipelineChange` are kept as aliases of `shared/stages.ts` for one release.
 */
export const pipelineStatuses = stages;
export type PipelineStatus = Stage;
export const pipelineStatusLabels: Record<PipelineStatus, string> = stageLabels;
/** A company with no stage event yet is New; there is no row for that. */
export const defaultPipelineStatus: PipelineStatus = defaultStage;

/** One recorded move of the stage. Append-only. */
export type PipelineChange = StageChange;

export interface LeadComment {
  id: number;
  lead_id: number;
  author: string;
  body: string;
  created_at: string;
  /** Set when the author has edited it. */
  updated_at: string | null;
  /** Worked out by the server for the viewer: authors edit their own comments. */
  can_edit: boolean;
  /** Authors delete their own; administrators may delete any. */
  can_delete: boolean;
}
/** What the lead detail carries for the CRM layer. */
export interface LeadCrm {
  stage: Stage;
  stage_changes: StageChange[];
  /** Alias of stage, kept for one release. */
  pipeline_status: PipelineStatus;
  /** Alias of stage_changes, kept for one release. */
  pipeline_changes: PipelineChange[];
  comments: LeadComment[];
}
