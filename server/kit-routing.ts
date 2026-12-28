import { keptFor } from '../shared/weekly-keep';
import { bridgeRequest } from './agy-http';
import { AiUnavailable, guardDispatch, type DispatchContext, type JobToken } from './ai-dispatch';
import { readerConfig } from './audit-config';
import { agyBridge, codexBridge, type BridgeRoute } from './funding';
import { noteWeekly, weeklyBlocked } from './weekly-keep';
import { workerControl, workerPaused } from './worker-controls';
import { dailyOrder, kindOf, look, mainWorker, stateOf } from './worker-pool';
import { agyUsage, usageOf } from './worker-usage';

export type KitChoice = NonNullable<JobToken['kit']>;
type AgyKit = Extract<KitChoice, { engine: 'agy' }>;

export function kitAgyWorkers(choice: AgyKit) {
  return dailyOrder().filter((key) => kindOf(key) === 'agy' && !choice.exhausted.has(key));
}

async function health(ctx: DispatchContext, bridge: BridgeRoute | null) {
  if (!bridge) return;
  try {
    const { status, body } = await bridgeRequest(
      '/health',
      10_000,
      undefined,
      ctx,
      undefined,
      bridge,
    );
    if (status === 200) return body;
  } catch {
    // Treat a missing reading as unknown, but never swallow cancellation or a settings change.
    guardDispatch(ctx.db, ctx);
  }
}

export class KitWaiting extends AiUnavailable {
  constructor(renews: string, disabled = false) {
    const at = new Date(renews).toUTCString();
    super(
      'quota_exhausted',
      'Waiting for agy Claude. Its weekly allowance renews on ' + at + '. ' +
        (disabled ? 'Codex is off for Flow kits in this project.' : 'Codex is unavailable.'),
      renews,
    );
  }
}

function requireEnabled(ctx: DispatchContext, renews: string) {
  const enabled = ctx.db.prepare(
    "SELECT flow_kit_codex FROM project_ai_settings WHERE project_id=? AND source='agy'",
  ).pluck().get(ctx.projectId);
  if (enabled !== 1) throw new KitWaiting(renews, true);
}

// Both a health reading and a lease refusal describe only the worker that supplied it.
// Keep a busy worker in contention and skip exhausted workers for this kit's checks too.
export async function kitAfterExhaustion(
  ctx: DispatchContext,
  choice: AgyKit,
  renews: string,
  workers = kitAgyWorkers(choice),
): Promise<KitChoice> {
  if (workers.includes(mainWorker)) return choice;
  await look(ctx.db, workers);
  guardDispatch(ctx.db, ctx);
  if (workers.some((worker) => stateOf(ctx.db, worker) !== 'out')) return choice;
  requireEnabled(ctx, renews);
  return { engine: 'codex', renews };
}

// Only raised for an agy writer lease, never for a run response.
export class ClaudeWeekExhausted extends AiUnavailable {
  constructor(readonly renews: string) {
    super('quota_exhausted', undefined, renews);
  }
}

export function exhaustedWeek(quota: unknown) {
  const { weekly } = usageOf(agyUsage(quota));
  return weekly?.used === 100 && Date.parse(weekly.resetsAt) > Date.now()
    ? weekly.resetsAt : undefined;
}

// Only a current, exhausted Claude week authorizes Codex. In particular, never use
// the default quota (Gemini), a five-hour limit or a failed request as that signal.
export async function kitWorker(ctx: DispatchContext): Promise<KitChoice> {
  const pinned = ctx.jobToken?.kit;
  if (pinned) return pinned;
  const choice: AgyKit = { engine: 'agy', exhausted: new Set() };
  const body = await health(ctx, agyBridge());
  const byOp = body?.usageByOp as Record<string, unknown> | undefined;
  const { weekly } = usageOf(byOp?.[ctx.op] ?? byOp?.video_kit ?? byOp?.audit_sonnet);
  if (!weekly || weekly.used < 100 || Date.parse(weekly.resetsAt) <= Date.now())
    return choice;
  choice.exhausted.add(mainWorker);
  return kitAfterExhaustion(ctx, choice, weekly.resetsAt);
}

// Health can rule out a worker, but its cached reading cannot authorize a run.
export async function checkKitCodex(ctx: DispatchContext, renews: string) {
  requireEnabled(ctx, renews);
  const paused = () => workerPaused('codex') || workerControl('codex').removing;
  const body = paused() ? undefined : await health(ctx, codexBridge());
  if (
    !body ||
    body.healthy === false ||
    body.auth === 'signed_out' ||
    body.limited ||
    paused()
  )
    throw new KitWaiting(renews);
  const { weekly } = usageOf(body.usage);
  if (weekly && Date.parse(weekly.resetsAt) > Date.now() &&
      weekly.used >= 100 - kitKeep(ctx)) throw new KitWaiting(renews);
}

export const kitKeep = (ctx: DispatchContext) => keptFor(readerConfig(ctx.db).keep_weekly, 'codex');

export function checkKitReading(
  ctx: DispatchContext,
  choice: Extract<KitChoice, { engine: 'codex' }>,
  usage: unknown,
) {
  const { renews, finishedAt } = choice;
  requireEnabled(ctx, renews);
  const { weekly, fiveHour } = usageOf(usage);
  const now = Date.now();
  if (
    workerPaused('codex') || workerControl('codex').removing ||
    !weekly ||
    Date.parse(weekly.resetsAt) <= now ||
    now - Date.parse(weekly.observedAt) > 120_000 ||
    (finishedAt !== undefined && Date.parse(weekly.observedAt) <= finishedAt) ||
    (fiveHour && fiveHour.used >= 100 && Date.parse(fiveHour.resetsAt) > now)
  ) throw new KitWaiting(renews);
  noteWeekly(ctx.db, 'codex', weekly);
  if (weekly.used >= 100 - kitKeep(ctx) || weeklyBlocked(ctx.db, 'codex', now))
    throw new KitWaiting(renews);
}
