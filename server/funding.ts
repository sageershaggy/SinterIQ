import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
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

// Only the private compose service or a local test server may receive the bearer.
export type BridgeRoute = { origin: string; token: string; engine: 'agy' | 'codex' | 'claude';
  /** An extra agy or Codex worker's own name, such as agy-2. The first ones go by their engine. */
  worker?: string;
};
function readBridge(engine: 'agy' | 'codex'): BridgeRoute | null {
  const prefix = engine === 'agy' ? 'AGY' : 'CODEX';
  const raw = process.env[prefix + '_BRIDGE_URL']?.trim();
  const token = process.env[prefix + '_BRIDGE_TOKEN']?.trim();
  if (!raw || !token || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (
    url.protocol !== 'http:' ||
    url.href !== url.origin + '/' ||
    !['imt-' + engine, 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    return null;
  return { origin: url.origin, token, engine };
}
export function agyBridge() {
  return readBridge('agy');
}
// Codex (ChatGPT sign-in) bridge: same protocol. Bulk imports it is attached to use it, daily work
// when it is on the fallback list, and live chat until agy has passed the chat test.
export function codexBridge() {
  return readBridge('codex');
}

export const bridgeContainersFile = 'bridge-containers.json';
/** agy and Codex workers added on the AI workers page. They are numbered from 2. */
export const extraNumbers = [2, 3];
/** Added containers of every kind together, Claude included. deploy/workers has the same number. */
export const maxAddedWorkers = 6;
export const extraUrl = (key: string) => 'http://imt-' + key + ':8790';
/**
 * [{"key":"agy-2","url":"http://imt-agy-2:8790","token":"64 hex characters"}] in the data folder.
 * Only the container of that name or a local test server may receive the bearer.
 */
export function extraBridges(engine?: 'agy' | 'codex'): (BridgeRoute & { worker: string })[] {
  try {
    const file = path.join(path.resolve(process.env.INNOVISTA_DATA_DIR || 'data'), bridgeContainersFile);
    const list: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) return [];
    const found = new Map<string, BridgeRoute & { worker: string }>();
    for (const entry of list) {
      const { key, url, token } = (entry ?? {}) as Record<string, unknown>;
      const kind = typeof key === 'string' && /^(agy|codex)-[23]$/.exec(key)?.[1] as 'agy' | 'codex' | undefined;
      if (
        kind && (!engine || engine === kind) && typeof key === 'string' &&
        typeof url === 'string' && (url === extraUrl(key) || /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(url)) &&
        URL.canParse(url) && typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
      )
        found.set(key, { origin: url, token, engine: kind, worker: key });
    }
    return [...found.values()].sort((a, b) => a.worker.localeCompare(b.worker));
  } catch {
    return [];
  }
}
/** Every agy and Codex worker that is set up. */
export const bridgeWorkers = () =>
  [agyBridge(), codexBridge(), ...extraBridges()].filter((route): route is BridgeRoute => !!route);
export const bridgeKey = (route: BridgeRoute) => route.worker ?? route.engine;
export const bridgeByKey = (key: string) =>
  key === 'agy' ? agyBridge() : key === 'codex' ? codexBridge()
    : (extraBridges().find((route) => route.worker === key) ?? null);

export const claudeWorkerFile = 'claude-worker.json';
/**
 * Extra bulk-qualification capacity from the owner's own computer. scripts/claude-relay.ts runs
 * inside this container while that computer is connected, listens on loopback only, and writes
 * this file with a fresh token. No file means no extra capacity. Only bulk jobs use it.
 */
export function claudeBridge(): (BridgeRoute & { workers: number }) | null {
  try {
    const file = path.join(path.resolve(process.env.INNOVISTA_DATA_DIR || 'data'), claudeWorkerFile);
    // The relay touches the file every few seconds. A stale one was left by a lost connection.
    if (Date.now() - statSync(file).mtimeMs > 60_000) return null;
    const { port, token, workers } = JSON.parse(readFileSync(file, 'utf8'));
    if (
      !Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      !Number.isInteger(workers) || workers < 1 || workers > maxClaudeWorkers
    )
      return null;
    return { origin: 'http://127.0.0.1:' + port, token, engine: 'claude', workers };
  } catch {
    return null;
  }
}
export const maxClaudeWorkers = 8;

export const claudeContainersFile = 'claude-containers.json';
/** One Claude account that helps with bulk checks: the owner's computer, or a container by address. */
export type ClaudeHelper = { key: string; route: BridgeRoute };
/**
 * Claude containers on the private network (deploy/claude/README.md). The operator writes this file
 * in the data folder: [{"url":"http://imt-claude-1:8790","token":"64 hex characters"}].
 */
export function claudeContainers(): ClaudeHelper[] {
  try {
    const file = path.join(path.resolve(process.env.INNOVISTA_DATA_DIR || 'data'), claudeContainersFile);
    const list: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) return [];
    const helpers = new Map<string, ClaudeHelper>();
    for (const entry of list) {
      if (helpers.size === maxClaudeContainers) break;
      const { url, token } = (entry ?? {}) as { url?: unknown; token?: unknown };
      // Only the private containers or a local test server may receive the bearer.
      if (
        typeof url === 'string' && /^http:\/\/(imt-claude-[1-9]|127\.0\.0\.1):\d{2,5}$/.test(url) &&
        URL.canParse(url) && typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
      )
        helpers.set(url, { key: url, route: { origin: url, token, engine: 'claude' } });
    }
    return [...helpers.values()];
  } catch {
    return [];
  }
}
export const ownComputer = 'computer';
/** Where IMT's own containers answer. A running job keeps workers ready for all of them. */
export const maxClaudeContainers = 5;
export const containerUrl = (n: number) => 'http://imt-claude-' + n + ':8790';
export function claudeHelper(key = ownComputer): BridgeRoute | null {
  if (key === ownComputer) return claudeBridge();
  return claudeContainers().find((helper) => helper.key === key)?.route ?? null;
}

const warned = new Set<string>();
export function agyGranted(project: ProjectIdentity): boolean {
  const uid = project?.ai_uid?.trim().toLowerCase();
  const grants = parseUidList(process.env.IMT_AGY_PROJECTS);
  if (!grants.size) return false;
  if (fundingMode() === 'strict') {
    const inHouse = parseUidList(process.env.IMT_INHOUSE_PROJECTS);
    for (const entry of grants) {
      if (!inHouse.has(entry) && !warned.has(entry)) {
        warned.add(entry);
        console.warn('[funding] Ignoring an IMT_AGY_PROJECTS entry outside IMT_INHOUSE_PROJECTS.');
      }
    }
    if (!uid || !inHouse.has(uid)) return false;
  }
  return !!uid && grants.has(uid) && !!agyBridge();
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
