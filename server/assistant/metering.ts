import { guardConfig, contextOf, AiUnavailable } from '../ai-dispatch';
import type { GenerationConfig } from '../ai';
import type { AssistantDeps } from './routes';
import { assertUsageModel, recordAiUsage } from '../ai-cost';
import type { DB } from '../database';
import { guardAiCall } from '../limits';
import { traceAssistant } from '../operations';
import { HttpError } from '../validation';
import { estimateTokens, reserve, settle } from './budget';
import {
  AiFailure,
  effectiveRequest,
  requestBody,
  type Converse,
  type ConverseReply,
  type ConverseRequest,
} from './converse';
import { configKey } from './settings';

// Prepare sensitive requests only after the platform allowance queue has cleared.
export type MeteredConverse = (
  config: GenerationConfig,
  request: ConverseRequest,
  prepare?: () => ConverseRequest,
) => Promise<ConverseReply>;

export function meteredConverse(
  db: DB,
  base: Converse,
  ctx: {
    projectId: number;
    actor: string;
    executionId?: string;
    reserveTokens?: number;
    beforeSend: () => { monthlyTokens: number };
    clock: () => number;
  },
): MeteredConverse {
  return async (current, initial, prepare) => {
    try {
      return await attempt(current, initial, prepare, false);
    } catch (error) {
      // One retry with reasoning off, only after a refusal that reported no usage. It runs the
      // full live checks, budget reservation and usage recording again.
      if (error instanceof AiFailure && error.needsReasoningOff && !error.usage)
        return attempt(current, initial, prepare, true);
      throw error;
    }
  };

  async function attempt(
    current: GenerationConfig,
    initial: ConverseRequest,
    prepare: (() => ConverseRequest) | undefined,
    reasoningOff: boolean,
  ): Promise<ConverseReply> {
    const dispatch = contextOf(current);
    // The agy route is metered by its own transport (live.ts); this path only sends to a key.
    if (current.provider === 'agy' || dispatch?.funding === 'agy')
      throw new HttpError(409, 'The assistant is not switched on yet.');
    const config = dispatch ? current : { ...current };
    assertUsageModel(db, config.model, config.api_key);
    return guardAiCall(
      db,
      config,
      async (onUsage) => {
        // The turn rechecks live access, readiness and the original credentials here.
        const { request, estimate, now, id } = db
          .transaction(() => {
            if (initial.signal?.aborted) throw new AiFailure('cancelled');
            const { monthlyTokens } = ctx.beforeSend();
            const prepared = prepare?.() ?? initial;
            const request = reasoningOff
              ? { ...prepared, reasoning_off: true }
              : effectiveRequest(config, prepared);
            if (
              current.api_key !== config.api_key ||
              current.source !== config.source ||
              configKey(current) !== configKey(config)
            )
              throw new HttpError(409, 'The assistant is not switched on yet.');
            const now = ctx.clock();
            if (now >= request.deadline) throw new AiFailure('timeout');
            const estimate =
              ctx.reserveTokens ?? estimateTokens(requestBody(config, request), request.max_tokens);
            guardConfig(config, ctx.projectId);
            const id = reserve(
              db,
              estimate,
              monthlyTokens,
              now,
              ctx.executionId,
              dispatch?.funding === 'project' ? ctx.projectId : null,
            );
            return { request, estimate, now, id };
          })
          .immediate();
        return traceAssistant(config, async (report) => {
          let usage: ConverseReply['usage'] = null;
          let charged = true;
          let refused = false;
          try {
            guardConfig(config, ctx.projectId);
            const reply = await base(config, request);
            usage = reply.usage;
            return reply;
          } catch (error) {
            if (error instanceof AiUnavailable) {
              refused = true;
              charged = false;
            }
            if (error instanceof AiFailure) {
              usage = error.usage;
              charged = error.charged;
              // A refusal that asks for the reasoning-off retry did no work: record it as free.
              if (error.needsReasoningOff && !usage) usage = { input_tokens: 0, output_tokens: 0 };
            }
            throw error;
          } finally {
            if (usage) {
              report(usage);
              onUsage(usage);
            } else if (charged) {
              // The platform allowance must also count a paid call that did not report its size.
              onUsage({
                input_tokens: estimate - request.max_tokens,
                output_tokens: request.max_tokens,
              });
            }
            settle(db, id, usage ? usage.input_tokens + usage.output_tokens : charged ? null : 0);
            if (!refused)
              recordAiUsage(db, {
                projectId: ctx.projectId,
                funding: dispatch?.funding,
                actor: ctx.actor,
                feature: 'other',
                task: 'assistant',
                provider: config.provider,
                model: config.model,
                inputTokens: usage?.input_tokens,
                outputTokens: usage?.output_tokens,
                createdAt: new Date(now).toISOString(),
              });
          }
        });
      },
      {
        ms: initial.deadline - ctx.clock(),
        error: new AiFailure('timeout'),
        // Stop releases a waiting turn at once instead of after the queue clears.
        signal: initial.signal,
        abortError: new AiFailure('cancelled'),
      },
    );
  }
}

// Keep the timeout inside metering so a stalled provider cannot leave the queue
// occupied or write usage a second time when its late reply arrives.
export function boundedConverse({ converse, clock }: AssistantDeps): Converse {
  return async (config, request) => {
    const remaining = request.deadline - clock();
    if (remaining <= 0) throw new AiFailure('timeout');
    if (request.signal?.aborted) throw new AiFailure('cancelled');
    let timer: NodeJS.Timeout | undefined;
    let stop: (() => void) | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AiFailure('timeout', true)), remaining);
      stop = () => reject(new AiFailure('cancelled', true));
      request.signal?.addEventListener('abort', stop, { once: true });
    });
    try {
      return await Promise.race([converse(config, request), timeout]);
    } catch (error) {
      if (error instanceof AiUnavailable || error instanceof AiFailure) throw error;
      throw new AiFailure('network', true);
    } finally {
      clearTimeout(timer);
      if (stop) request.signal?.removeEventListener('abort', stop);
    }
  };
}
