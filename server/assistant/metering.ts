import { recordAiUsage } from '../ai-cost';
import type { DB } from '../database';
import { guardAiCall } from '../limits';
import { traceAssistant } from '../operations';
import { HttpError } from '../validation';
import { estimateTokens, reserve, settle } from './budget';
import { AiFailure, requestBody, type Converse, type ConverseReply } from './converse';
import { configKey } from './settings';

export function meteredConverse(
  db: DB,
  base: Converse,
  ctx: {
    projectId: number;
    actor: string;
    beforeSend: () => { monthlyTokens: number };
    clock: () => number;
  },
): Converse {
  return (current, request) => {
    const config = { ...current };
    return guardAiCall(
      db,
      config,
      async (onUsage) => {
        // The turn rechecks live access, readiness and the original credentials here.
        const { monthlyTokens } = ctx.beforeSend();
        if (
          current.api_key !== config.api_key ||
          current.source !== config.source ||
          configKey(current) !== configKey(config)
        )
          throw new HttpError(409, 'The assistant is not switched on yet.');
        const now = ctx.clock();
        if (now >= request.deadline) throw new AiFailure('timeout');
        const estimate = estimateTokens(requestBody(config, request), request.max_tokens);
        const id = reserve(db, estimate, monthlyTokens, now);
        return traceAssistant(config, async (report) => {
          let usage: ConverseReply['usage'] = null;
          let charged = true;
          try {
            const reply = await base(config, request);
            usage = reply.usage;
            return reply;
          } catch (error) {
            if (error instanceof AiFailure) {
              usage = error.usage;
              charged = error.charged;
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
            recordAiUsage(db, {
              projectId: ctx.projectId,
              actor: ctx.actor,
              feature: 'other',
              provider: config.provider,
              model: config.model,
              inputTokens: usage?.input_tokens,
              outputTokens: usage?.output_tokens,
              createdAt: new Date(now).toISOString(),
            });
          }
        });
      },
      { ms: request.deadline - ctx.clock(), error: new AiFailure('timeout') },
    );
  };
}
