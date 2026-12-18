import { presetsForKey } from './ai-providers';

/**
 * Models by task: the shared contract between the server and the Settings screen.
 *
 * Every AI call belongs to one task group. A group either follows the workspace default
 * model (`null`) or names its own model on the same provider and key.
 */
export const aiTaskIds = ['screening', 'qualification', 'writing', 'dna', 'assistant'] as const;
export type AiTaskId = (typeof aiTaskIds)[number];

export const aiTaskInfo: Record<AiTaskId, { name: string; description: string }> = {
  screening: {
    name: 'Sorting and screening',
    description:
      'Sort replies, screen imports, assess discovered companies and read buying signals.',
  },
  qualification: {
    name: 'Research and qualification',
    description: 'Research companies and check them against your training.',
  },
  writing: {
    name: 'Writing and replies',
    description: 'Write emails, replies, proposals and video scripts.',
  },
  dna: {
    name: 'Company DNA and training',
    description: 'Read company sources and suggest training rules.',
  },
  assistant: {
    name: 'Assistant chat',
    description: 'Answer questions and use Assistant tools.',
  },
};

/** A saved model per task; `null` follows the workspace default. */
export type AiTaskModels = Record<AiTaskId, string | null>;

/** GET /api/settings/ai-tasks (Manager only). */
export interface AiTaskSettingsResponse {
  /** Increases on every save; a save with an older revision is refused with 409. */
  revision: number;
  provider: string;
  default_model: string;
  tasks: AiTaskModels;
  /** The model each task really uses after falling back to the default. */
  effective: Record<AiTaskId, string>;
}

/** PUT /api/settings/ai-tasks (Manager only, CSRF). Responds with AiTaskSettingsResponse. */
export interface AiTaskSettingsRequest {
  revision: number;
  tasks: AiTaskModels;
}

/** GET /api/settings/ai-tasks/estimates (Manager only). */
export interface AiTaskEstimate {
  task: AiTaskId;
  model: string;
  /** Spend recorded this calendar month in USD micros, or null when prices are missing. */
  month_micros: number | null;
  /** Estimated cost of a typical unit of this task in USD micros, or null when unknown. */
  unit_micros: number | null;
  /** Plain words for the unit, for example "100 replies sorted". */
  unit_label: string;
  /** True when the model has no saved price, so the estimate is missing. */
  missing_price: boolean;
}
export interface AiTaskEstimatesResponse {
  estimates: AiTaskEstimate[];
}

export const AI_TASK_MODEL_MAX_LENGTH = 120;

/** A model name a person may save: letters, digits and . _ : / - only, up to 120 characters. */
export const aiTaskModelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;

const credentialLikeModelPrefix = /^(AIza|sk-|gsk_|hf_|xai-|csk-|fw_|tgp_|bearer)/i;

/** True when a value looks like a pasted API key or Bearer token rather than a model ID. */
export function isCredentialLikeTaskModel(id: string): boolean {
  return credentialLikeModelPrefix.test(id) || presetsForKey(id).length > 0;
}

/**
 * Single set of model-ID rules shared between the UI and server:
 * valid pattern, length <= 120, no URL scheme ('://'), not a Decisions/Jev model
 * ('typesafe/jev*'), and not credential-like.
 */
export function isValidTaskModel(id: string): boolean {
  if (typeof id !== 'string' || id.length === 0 || id.length > AI_TASK_MODEL_MAX_LENGTH) {
    return false;
  }
  if (!aiTaskModelPattern.test(id)) return false;
  if (id.includes('://')) return false;
  if (id.toLowerCase().startsWith('typesafe/jev')) return false;
  if (isCredentialLikeTaskModel(id)) return false;
  return true;
}
