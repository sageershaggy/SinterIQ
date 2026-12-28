import type { ProviderPreset } from './ai-providers';
import type { Role } from './roles';

export const assistantAccessDenied =
  'Your Manager has not given you access to the Assistant for this project.';

export interface AssistantMember {
  id: number;
  name: string;
  role: Role;
  allowed: boolean;
}

export interface AssistantMembersResponse {
  members: AssistantMember[];
  revision: string;
}

export const projectAiSources = ['workspace_key', 'project_key', 'agy'] as const;
export type ProjectAiSource = (typeof projectAiSources)[number];

export type FundingMode = 'workspace' | 'strict';
export type AiFunding = 'workspace' | 'project' | 'agy';

export const DEFAULT_ASSISTANT_MONTHLY_TOKENS = 5_000_000;
export const DEFAULT_AGY_RESERVE_WEEKLY = 0.2;
export const DEFAULT_AGY_RESERVE_5H = 0.15;
export const MIN_AGY_RESERVE = 0.05;
export const MAX_AGY_RESERVE = 0.9;

/** Summary of a project's AI funding and provider setup, safe for all project members (no secrets or previews). */
export interface ProjectAiSummary {
  project_id: number;
  ai_uid: string;
  funding_mode: FundingMode;
  in_house: boolean;
  agy_granted: boolean;
  ai_suspended: boolean;
  source: ProjectAiSource;
  stored_source: ProjectAiSource | null;
  source_allowed: boolean;
  allowed_sources: ProjectAiSource[];
  provider: '' | 'gemini' | 'openai_compatible';
  preset: '' | ProviderPreset;
  base_url: string;
  model: string;
  has_api_key: boolean;
  has_tavily_key: boolean;
  has_places_key: boolean;
  assistant_enabled: boolean;
  assistant_monthly_tokens: number;
  /** Included only for projects granted agy (design 3.5, D5). */
  agy_reserve_weekly?: number;
  flow_kit_codex?: boolean;
  agy_reserve_5h?: number;
  revision: number;
  updated_at: string;
  updated_by: string;
}

/** Manager-only view adding masked key previews (never raw keys). */
export interface ProjectAiManagerView extends ProjectAiSummary {
  api_key_preview: string;
  tavily_key_preview: string;
  places_key_preview: string;
}

export type ProjectAssistantReason =
  | 'locked'
  | 'wrong_provider'
  | 'no_key'
  | 'untested_model'
  | 'unavailable'
  | 'off'
  | null;

/** HTTP response from GET /api/projects/:projectId/ai for non-Manager members (and View as). */
export interface ProjectAiMemberResponse extends ProjectAiSummary {
  ai_ready: boolean;
  ai_message: string;
  assistant_ready: boolean;
}

/** HTTP response from GET/PUT /api/projects/:projectId/ai for Managers (outside View as). */
export interface ProjectAiManagerResponse extends ProjectAiManagerView {
  ai_ready: boolean;
  ai_message: string;
  assistant_ready: boolean;
  assistant_tested: boolean;
  assistant_reason: ProjectAssistantReason;
  assistant_used_this_month: number;
  /** Optional plain-English notice returned when a save adjusted a dependent flag (e.g. turning off Assistant). */
  message?: string;
}

/** HTTP response from POST /api/projects/:projectId/ai/test. */
export interface ProjectAiTestResponse {
  ok: true;
  provider: 'gemini' | 'openai_compatible';
  preset: ProviderPreset;
  model: string;
  latency_ms: number;
  checked_at: string;
}

/** Payload accepted by saveProjectAi. */
export interface SaveProjectAiInput {
  source: ProjectAiSource;
  provider?: '' | 'gemini' | 'openai_compatible';
  preset?: '' | ProviderPreset;
  base_url?: string;
  model?: string;
  api_key?: string;
  clear_api_key?: boolean;
  tavily_key?: string;
  clear_tavily_key?: boolean;
  places_key?: string;
  clear_places_key?: boolean;
  assistant_enabled?: boolean;
  assistant_monthly_tokens?: number;
  agy_reserve_weekly?: number;
  flow_kit_codex?: boolean;
  agy_reserve_5h?: number;
  /** Project's permanent AI ID. Required on PUT /api/projects/:projectId/ai to prevent saving to a replacement project. */
  ai_uid?: string;
  /** Required optimistic concurrency check against project_ai_settings.revision (0 when never saved). */
  revision: number;
  /** Optional optimistic concurrency check against projects.revision. */
  project_revision?: number;
}
