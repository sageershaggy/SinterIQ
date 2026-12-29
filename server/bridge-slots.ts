import { bridgeRequest } from './agy-http';
import { agyBridge, bridgeByKey, claudeBridge, claudeContainers, claudeHelper, codexBridge, extraBridges, ownComputer, type BridgeRoute, type ClaudeHelper } from './funding';
import type { UsageWindow } from '../shared/ai-workers';
import { allowedSlots, workerName } from './worker-controls';
import { agyUsage, usageOf } from './worker-usage';

/** The most jobs this bridge may run at once (JOB_SLOTS in services/agy-bridge). Only the first agy and Codex are sized for more. */
export const maxBridgeSlots = (key: string) => (key === 'agy' || key === 'codex' ? 50 : 8);

/** What each bridge last reported, by address, so another bridge never inherits a count. */
const known = new Map<string, number>();
/** The most each has reported. Checks started before a bridge got smaller still run. */
const peak = new Map<string, number>();

/** The last weekly reading of each worker, by its key. Null: a Claude container answered without one. */
export const weeklySeen = new Map<string, UsageWindow | null>();
// Only workers explicitly advertising audit support can take an audit.
export const auditHealth = new Map<string, {
  gemini?: ReturnType<typeof usageOf>;
  usage: ReturnType<typeof usageOf>; quota: unknown; active: number; slots: number;
  grouped: boolean; version: unknown;
  modelErrors: Map<string, { reason: string; retryAt: number }>;
}>();
export function blockAuditModel(origin: string, reader: string, reason: string) {
  auditHealth.get(origin)?.modelErrors.set(reader, { reason, retryAt: Date.now() + 45 * 60_000 });
}

// A refusal may reveal exhaustion before the next health poll. Never put this
// reading into the default (Gemini) cache, including on older bridges.
export function noteClaudeQuota(route: BridgeRoute, quota: unknown) {
  const health = auditHealth.get(route.origin);
  if (!health?.grouped) return;
  const usage = usageOf(agyUsage(quota));
  if (!usage.weekly || usage.weekly.observedAt < (health.usage.weekly?.observedAt ?? '')) return;
  health.usage = usage;
  weeklySeen.set((route.worker || route.engine) + ':claude', usage.weekly);
}

function seeReaders(origin: string, body: Record<string, unknown>) {
  if (body.auditReaders === true && body.auth === 'signed_in' && !body.limited && body.healthy !== false) {
    const old = auditHealth.get(origin);
    const byOp = body.usageByOp as Record<string, unknown> | undefined;
    const grouped = !!byOp;
    const slots = Number(body.slots) || 0;
    auditHealth.set(origin, {
      version: body.version,
      modelErrors: old?.slots === slots && old.version === body.version ? old.modelErrors : new Map(),
      grouped, usage: usageOf(grouped ? byOp.audit_sonnet : body.quota ? agyUsage(body.quota) : body.usage),
      // Older agy bridges also advertise auditReaders, but only support Claude.
      gemini: byOp?.audit_gemini === undefined ? undefined : usageOf(byOp.audit_gemini),
      quota: body.quota, active: Number(body.active) || 0, slots,
    });
  } else auditHealth.delete(origin);
}
function see(key: string, usage: unknown) {
  const { weekly } = usageOf(usage);
  if (weekly) weeklySeen.set(key, weekly);
}

/** Jobs this bridge runs at once. One until it says otherwise. */
export function bridgeSlots(route: BridgeRoute | null) {
  return (route && known.get(route.origin)) || 1;
}

/** Bulk checks a Manager lets this bridge run at once. Other AI work is not held back. */
export function bulkSlots(key: string) {
  const route = bridgeByKey(key);
  return route ? allowedSlots(key, bridgeSlots(route)) : 0;
}

/** All bridges together, for sizing the analysis pool. */
export function allBridgeSlots() {
  return [agyBridge(), codexBridge(), ...extraBridges()].reduce((n, b) => n + ((b && peak.get(b.origin)) || 1), 0);
}

/**
 * Asks a bridge how many jobs it runs at once. A bridge from before this feature reports no
 * count and has one slot. When it does not answer, the last count stands.
 */
export async function learnBridgeSlots(route: BridgeRoute, signal?: AbortSignal) {
  // Whether it takes work now. The caller decides what that means.
  let ready = false;
  try {
    const { status, body } = await bridgeRequest(
      '/health',
      10_000,
      undefined,
      undefined,
      signal,
      route,
    );
    if (status !== 200) {
      auditHealth.delete(route.origin);
      return false;
    }
    seeReaders(route.origin, body);
    // An added worker starts signed out, so it has to say that it is signed in.
    ready = body.healthy !== false &&
      (route.worker ? body.auth === 'signed_in' : body.auth !== 'signed_out');
    const key = route.worker || route.engine;
    const byOp = body.usageByOp as Record<string, unknown> | undefined;
    see(key, route.engine === 'agy' ? byOp?.dna ?? agyUsage(body.quota) : body.usage);
    const readers = auditHealth.get(route.origin);
    if (route.engine === 'agy' && readers?.grouped) see(key + ':claude', readers.usage);
    const slots = Number.isInteger(body.slots) ? Number(body.slots) : 1;
    const count = Math.min(Math.max(slots, 1), maxBridgeSlots(route.worker || route.engine));
    known.set(route.origin, count);
    peak.set(route.origin, Math.max(count, peak.get(route.origin) ?? 1));
  } catch {
    if (!signal?.aborted) auditHealth.delete(route.origin);
    // The jobs themselves report an unreachable bridge.
  }
  return ready;
}

/** The most checks one Claude container may run at once (JOB_SLOTS in deploy/claude). */
export const maxContainerSlots = 12;
const containerSlots = new Map<string, number>();
const containerPeak = new Map<string, number>();
const containerReturns = new Map<string, number>();

/** Checks this Claude account takes at once: 0 while it is away, signed out, at its limit or paused. */
export const claudeSlots = (key: string) => allowedSlots(workerName(key), claudeCapacity(key));
/** What the account itself offers, whether or not a Manager paused it. */
export function claudeCapacity(key: string) {
  if (key === ownComputer) return claudeBridge()?.workers ?? 0;
  // The operator may remove a container while a job runs.
  return claudeHelper(key) ? (containerSlots.get(key) ?? 0) : 0;
}
/**
 * Changes whenever the account comes back: a new connection of the owner's computer, or a container
 * with room again after having none. Failures from before then say nothing about it.
 */
export function claudeConnection(key: string) {
  const token = claudeHelper(key)?.token;
  return token && token + ':' + (containerReturns.get(key) ?? 0);
}
/** All Claude accounts together, for sizing the analysis pool. */
export function allClaudeSlots() {
  return claudeContainers().reduce((n, { key }) => n + (containerPeak.get(key) ?? 0), claudeCapacity(ownComputer));
}
/** False while a container is unknown or was last seen without room: it may have recovered. */
export const claudeSlotsReady = () => claudeContainers().every(({ key }) => containerSlots.get(key));
/** Asks every container. One that does not answer gets no work until it does. */
export async function learnClaudeSlots(signal?: AbortSignal) {
  await Promise.all(claudeContainers().map((helper) => learnClaudeContainer(helper, signal)));
}
export async function learnClaudeContainer({ key, route }: ClaudeHelper, signal?: AbortSignal) {
  let count = 0;
  try {
    const { status, body } = await bridgeRequest('/health', 10_000, undefined, undefined, signal, route);
    if (status === 200) {
      seeReaders(route.origin, body);
      if (body.usage === null) weeklySeen.set(workerName(key), null);
      else see(workerName(key), body.usage);
    }
    if (status === 200 && Number.isInteger(body.slots))
      count = Math.min(Math.max(Number(body.slots), 0), maxContainerSlots);
  } catch {
    if (signal?.aborted) return;
  }
  if (!count) auditHealth.delete(route.origin);
  if (count && !containerSlots.get(key)) containerReturns.set(key, (containerReturns.get(key) ?? 0) + 1);
  containerSlots.set(key, count);
  containerPeak.set(key, Math.max(count, containerPeak.get(key) ?? 0));
}
