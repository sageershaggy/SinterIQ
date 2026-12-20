import type { FundingMode, ProjectAiSource } from '../shared/project-ai';

export type { FundingMode, ProjectAiSource };

export type ProjectIdentity = { ai_uid?: string | null } | null | undefined;

function parseUidList(raw: string | undefined): Set<string> {
  const uids = new Set<string>();
  if (!raw) return uids;
  for (const entry of raw.split(',')) {
    const uid = entry.trim().toLowerCase();
    if (uid) uids.add(uid);
  }
  return uids;
}

/**
 * Install funding mode (owner-controlled server env only):
 * - unset / blank / 'workspace' -> 'workspace'
 * - 'strict' -> 'strict'
 * - anything else -> fails closed to 'strict' and logs an error.
 */
export function fundingMode(): FundingMode {
  const raw = process.env.IMT_FUNDING_MODE?.trim();
  if (!raw || raw === 'workspace') return 'workspace';
  if (raw === 'strict') return 'strict';
  console.error('[funding] Unrecognised IMT_FUNDING_MODE; treating as strict.');
  return 'strict';
}

/**
 * Whether the project is an in-house project eligible for workspace-funded AI.
 * In workspace mode every project is treated as in-house; in strict mode only projects whose
 * immutable ai_uid appears in IMT_INHOUSE_PROJECTS (comma-separated, trimmed, case-insensitive).
 */
export function isInHouse(project: ProjectIdentity): boolean {
  if (fundingMode() === 'workspace') return true;
  const uid = project?.ai_uid?.trim().toLowerCase() ?? '';
  if (!uid) return false;
  return parseUidList(process.env.IMT_INHOUSE_PROJECTS).has(uid);
}

/**
 * Whether the project is granted access to the agy bridge.
 * Always false in P1 (no bridge env exists yet; Task 8 wires IMT_AGY_PROJECTS + bridge env).
 */
export function agyGranted(_project: ProjectIdentity): boolean {
  return false;
}

/** Default AI source for a project before any per-project setting is saved. */
export function defaultSource(project: ProjectIdentity): ProjectAiSource {
  return isInHouse(project) ? 'workspace_key' : 'project_key';
}

/** Sources the server environment permits a Manager to pick for this project (design 3.3). */
export function allowedSources(project: ProjectIdentity): ProjectAiSource[] {
  const sources: ProjectAiSource[] = [];
  if (isInHouse(project)) sources.push('workspace_key');
  sources.push('project_key');
  if (agyGranted(project)) sources.push('agy');
  return sources;
}

export function isSourceAllowed(project: ProjectIdentity, source: ProjectAiSource): boolean {
  return allowedSources(project).includes(source);
}

/** Emergency kill switch turning every AI route off in strict-aware builds. */
export function aiSuspended(): boolean {
  return process.env.IMT_AI_SUSPENDED?.trim() === '1';
}
