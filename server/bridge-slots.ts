import { bridgeRequest } from './agy-http';
import { agyBridge, codexBridge, type BridgeRoute } from './funding';

/** The most jobs one bridge may run at once (JOB_SLOTS in services/agy-bridge). */
export const maxBridgeSlots = 4;

/** What each bridge last reported, by address, so another bridge never inherits a count. */
const known = new Map<string, number>();

/** Jobs this bridge runs at once. One until it says otherwise. */
export function bridgeSlots(route: BridgeRoute | null) {
  return (route && known.get(route.origin)) || 1;
}

/** Both bridges together, for sizing the analysis pool. */
export function allBridgeSlots() {
  return bridgeSlots(agyBridge()) + bridgeSlots(codexBridge());
}

/**
 * Asks a bridge how many jobs it runs at once. A bridge from before this feature reports no
 * count and has one slot. When it does not answer, the last count stands.
 */
export async function learnBridgeSlots(route: BridgeRoute, signal?: AbortSignal) {
  try {
    const { status, body } = await bridgeRequest(
      '/health',
      10_000,
      undefined,
      undefined,
      signal,
      route,
    );
    if (status !== 200) return;
    const slots = Number.isInteger(body.slots) ? Number(body.slots) : 1;
    known.set(route.origin, Math.min(Math.max(slots, 1), maxBridgeSlots));
  } catch {
    // The jobs themselves report an unreachable bridge.
  }
}
