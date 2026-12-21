import type { AiFunding } from '../shared/ai-cost';
import { beforeAttempt, beforeWorkspaceOnlyAttempt, fundingOf } from './ai-dispatch';
import { context, createContextKey, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { AiConfig, Generate, GenerateOptions } from './ai';
import type { TavilySearchFn } from './tavily';
import { tracer } from './request-telemetry';

import type { GooglePlacesSearchFn } from './google-places';
import type { createDecision } from './decisions';
import type { WebSearch } from './web-search';
import { knownInstruction } from './inspection-prompts';
import type { ListModels } from './ai-settings';
import type { Send } from './email';
import type { ReadInbox } from './imap';

type Details = {
  destination?: string;
  error_code?: string;
  feature?: string;
  ai?: boolean;
  funding?: AiFunding;
  cached_tokens?: number;
  reasoning_tokens?: number;
  operation: string;
  model?: string;
  provider?: string;
  input_tokens?: number;
  output_tokens?: number;
  status?: number;
  units?: number;
};
export type Operation = Details & {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  attempt: number;
  started_at: string;
  duration_ms: number;
  ok: boolean;
};
type Sink = (event: Operation, payload?: () => unknown) => void;
const key = createContextKey('imt.project.operations');
const counterKey = createContextKey('imt.operation.sequence');
export function withOperations<T>(sink: Sink, next: () => T): T {
  return context.with(
    context.active().setValue(key, sink).setValue(counterKey, new Map<string, number>()),
    next,
  );
}
const instructionContext = createContextKey('imt.operation.template');
export function withSafeInstruction<T>(template: string, run: () => T) {
  return context.with(context.active().setValue(instructionContext, template), run);
}
const usageContext = createContextKey('imt.operation.usage');
const featureContext = createContextKey('imt.operation.feature');
export function withFeature<T>(feature: string, run: () => T) {
  return context.with(context.active().setValue(featureContext, feature), run);
}
export function extraTokens(cached: unknown, reasoning: unknown) {
  const target = context.active().getValue(usageContext) as Details | undefined;
  if (!target) return;
  if (typeof cached === 'number' && Number.isSafeInteger(cached) && cached >= 0)
    target.cached_tokens = cached;
  if (typeof reasoning === 'number' && Number.isSafeInteger(reasoning) && reasoning >= 0)
    target.reasoning_tokens = reasoning;
}
function failureCode(error: unknown, status?: number) {
  if (status === 429) return 'throttled';
  if (status === 504 || status === 408) return 'timeout';
  const message = error instanceof Error ? error.message : '';
  if (/timeout|timed out|deadline/i.test(message)) return 'timeout';
  if (/usage limit|out of credits/i.test(message)) return 'insufficient_quota';
  if (/rate limit|quota|too many requests|429/i.test(message)) return 'throttled';
  if (/JSON|parse|invalid response/i.test(message)) return 'invalid_response';
  return status ? 'http_error' : 'failed';
}
async function observe<T>(
  details: Details,
  run: () => Promise<T>,
  payload?: (result: T) => unknown,
): Promise<T> {
  const sink = context.active().getValue(key) as Sink | undefined;
  if (!sink) return run();
  const parent_span_id = trace.getActiveSpan()?.spanContext().spanId ?? null;
  details.feature ??= context.active().getValue(featureContext) as string | undefined;
  // Number attempts at start so concurrent provider responses arriving out of order do not change their sequence.
  const counts = context.active().getValue(counterKey) as Map<string, number>;
  const group = parent_span_id + '|' + details.operation + '|' + (details.destination ?? '');
  const attempt = (counts.get(group) ?? 0) + 1;
  counts.set(group, attempt);
  const started_at = new Date().toISOString();
  const start = performance.now();
  return tracer.startActiveSpan(details.operation, { kind: SpanKind.CLIENT }, async (span) => {
    let ok = false;
    let result: T | undefined;
    try {
      const complete = await context.with(context.active().setValue(usageContext, details), run);
      result = complete;
      ok = !details.status || details.status < 400;
      if (!ok) details.error_code = failureCode(null, details.status);
      return complete;
    } catch (error) {
      details.error_code = failureCode(error);
      throw error;
    } finally {
      if (!ok) span.setStatus({ code: SpanStatusCode.ERROR });
      const { traceId, spanId } = span.spanContext();
      span.end();
      try {
        sink(
          {
            ...details,
            trace_id: traceId,
            span_id: spanId,
            parent_span_id,
            attempt,
            started_at,
            duration_ms: Math.round(performance.now() - start),
            ok,
          },
          payload ? () => payload(result!) : undefined,
        );
      } catch {
        /* Telemetry must never fail a provider request. */
      }
    }
  });
}
export function traceGeneration(base: Generate): Generate {
  return (config, system, input, options) => {
    const safeSystem = knownInstruction(system)
      ? system
      : ((context.active().getValue(instructionContext) as string | undefined) ?? '[redacted]');
    const operation = safeSystem.startsWith('Plan short public web searches')
      ? 'Search templates'
      : safeSystem.startsWith('Screen possible buyers')
        ? 'Buyer screening'
        : safeSystem.startsWith('Independently verify buyer signals')
          ? 'Evidence verification'
          : 'AI generation';
    const funding = fundingOf(config);
    const details: Details = {
      operation,
      ai: true,
      funding,
      destination:
        config.provider === 'agy'
          ? 'imt-agy'
          : config.provider === 'gemini'
            ? 'generativelanguage.googleapis.com'
            : safeHost(config.base_url),
      model: config.model,
      provider: funding === 'agy' ? 'agy' : config.preset || config.provider,
    };
    return observe(
      details,
      () =>
        base(config, system, input, {
          ...options,
          onUsage(usage) {
            extraTokens(usage.cache_read, usage.thinking);
            details.input_tokens = (details.input_tokens ?? 0) + usage.input_tokens;
            details.output_tokens = (details.output_tokens ?? 0) + usage.output_tokens;
            options?.onUsage?.(usage);
            if (usage.model) details.model = usage.model;
            if (usage.model?.startsWith('agy/codex-')) details.destination = 'imt-codex';
          },
        }),
      (result) => ({ system: safeSystem, input, result: result ?? null }),
    );
  };
}
// Assistant text is private even when a Manager enables inspection. Never
// supply observe with a payload reader for this operation.
export function traceAssistant<T>(
  config: AiConfig,
  run: (report: NonNullable<GenerateOptions['onUsage']>) => Promise<T>,
) {
  const details: Details = {
    operation: 'Assistant',
    funding: fundingOf(config),
    feature: 'other',
    ai: true,
    provider: config.preset || config.provider,
    model: config.model,
    destination: safeHost(config.base_url),
  };
  return observe(details, () =>
    run(({ input_tokens, output_tokens }) => {
      details.input_tokens = input_tokens;
      details.output_tokens = output_tokens;
    }),
  );
}
export function tracePreview(
  candidates: Array<{ website: string; screen?: { decision: string } | null }>,
  vendors: number,
  listings: number,
) {
  return observe(
    { operation: 'Discovery preview' },
    async () => undefined,
    () => ({
      input: { vendors, listings },
      result: candidates.map((c) => ({
        domain: c.website ? new URL(c.website).hostname : '',
        decision: c.screen?.decision || 'unscreened',
      })),
    }),
  );
}
export function traceSearch(search: TavilySearchFn, showQuery = true): TavilySearchFn {
  return (params) => {
    const details: Details = {
      operation: 'Tavily search', provider: 'tavily', funding: params.dispatch?.funding,
    };
    return observe(
      details,
      async () => {
        beforeAttempt(params.dispatch);
        const hits = await search(params);
        details.units = 1;
        return hits;
      },
      (hits) => ({
        input: { query: showQuery ? params.query.slice(0, 380) : '[redacted]' },
        result: hits?.map((hit) => ({ domain: new URL(hit.url).hostname })),
      }),
    );
  };
}
// Never put a tenant, contact, custom subdomain, request path, key or query into metadata.
function safeHost(raw?: string): string {
  try {
    const host = new URL(raw || '').hostname;
    const known = [
      'api.tavily.com',
      'places.googleapis.com',
      'generativelanguage.googleapis.com',
      'openrouter.ai',
      'api.openai.com',
      'api.anthropic.com',
      'api.upwork.com',
      'api.groq.com',
      'api.deepseek.com',
    ];
    return known.includes(host) ? host : 'external host';
  } catch {
    return 'unknown';
  }
}

export function tracePlaces(search: GooglePlacesSearchFn): GooglePlacesSearchFn {
  return (params) => {
    const details: Details = {
      operation: 'Google Places search', provider: 'google_places', funding: params.dispatch?.funding,
    };
    return observe(
      details,
      async () => {
        beforeAttempt(params.dispatch);
        const hits = await search(params);
        // Match the Places API usage ledger's page-based unit convention.
        details.units = Math.max(1, Math.ceil(hits.length / 20));
        return hits;
      },
      (hits) => ({
        input: {
          query: [params.query.trim(), params.location.trim()].filter(Boolean).join(' in '),
        },
        result: hits?.map((h) => ({ domain: h.websiteUri ? new URL(h.websiteUri).hostname : '' })),
      }),
    );
  };
}
export function traceModels(list: ListModels): ListModels {
  return (params) => {
    const details: Details = { operation: 'List models', provider: params.provider };
    return observe(details, async () => {
      const result = await list(params);
      details.status = result.ok ? 200 : result.status;
      return result;
    });
  };
}
export function traceSend(send: Send): Send {
  return (...args) =>
    observe({ operation: 'SMTP submission', provider: 'smtp' }, () => send(...args));
}
export function traceInbox(receive: ReadInbox): ReadInbox {
  return (...args) =>
    observe({ operation: 'IMAP retrieval', provider: 'imap' }, () => receive(...args));
}
export function traceGemini<T>(run: () => Promise<T>) {
  return observe(
    {
      operation: 'Gemini SDK',
      provider: 'gemini',
      destination: 'generativelanguage.googleapis.com',
    },
    run,
  );
}
export function traceRepair(counts: {
  invalid_format: number;
  missing_rules: number;
  invalid_citations: number;
  disputed_exclusions: number;
}) {
  return observe(
    { operation: 'Qualification repair', feature: 'qualification' },
    async () => undefined,
    () => ({ input: counts }),
  );
}
// Jev and OpenRouter search do not use Generate. Read only numeric usage in the
// active provider span. Never log raw response JSON or reasoning content.
export function traceProviderUsage(raw: unknown, model: string) {
  const target = context.active().getValue(usageContext) as Details | undefined;
  if (!target?.ai || !['Jev decision', 'Web search'].includes(target.operation)) return;
  target.model = model;
  const usage = (raw as { usage?: Record<string, unknown> } | null)?.usage;
  const input = usage?.prompt_tokens,
    output = usage?.completion_tokens;
  if (typeof input === 'number' && Number.isSafeInteger(input) && input >= 0)
    target.input_tokens = input;
  if (typeof output === 'number' && Number.isSafeInteger(output) && output >= 0)
    target.output_tokens = output;
  extraTokens(
    (usage?.prompt_tokens_details as { cached_tokens?: number })?.cached_tokens,
    (usage?.completion_tokens_details as { reasoning_tokens?: number })?.reasoning_tokens,
  );
}
export function traceWebSearch(search: WebSearch): WebSearch {
  return (params) =>
    observe(
      { operation: 'Web search', provider: 'openrouter', ai: true, feature: 'research', funding: params.dispatch?.funding },
      () => {
        beforeWorkspaceOnlyAttempt(params.dispatch);
        return search(params);
      },
      (hits) => ({ result: hits?.map((h) => ({ domain: new URL(h.url).hostname })) }),
    );
}
export function traceDecisions(decide: typeof createDecision): typeof createDecision {
  return (params) => {
    const details: Details = {
      operation: 'Jev decision',
      funding: params.dispatch?.funding,
      ai: true,
      provider: 'openrouter',
      model: params.model,
    };
    return observe(
      details,
      async () => {
        beforeWorkspaceOnlyAttempt(params.dispatch);
        const result = await decide(params);
        details.model = result.model;
        return result;
      },
      (response) => ({
        input: { count: Object.keys(params.questions).length },
        result: response ? { answers: Object.values(response.answers) } : null,
      }),
    );
  };
}
export function traceQualification(result: {
  decision: string;
  score: number;
  criteria: unknown[];
  exclusions: unknown[];
}) {
  return observe(
    { operation: 'Saved qualification', feature: 'qualification' },
    async () => undefined,
    () => ({
      result: {
        decision: result.decision,
        score: result.score,
        criteria: result.criteria,
        exclusions: result.exclusions,
      },
    }),
  );
}
// An HTTP redirect's caller receives the final response, but the first
// operation must retain the redirect status rather than the final status.
export function markRedirect(status: number) {
  const current = context.active().getValue(usageContext) as Details | undefined;
  if (current?.operation.startsWith('HTTP ')) current.status = status;
}
export function traceNetwork<T extends { status: number }>(
  method: string,
  run: () => Promise<T>,
  raw?: string,
) {
  const details: Details = {
    destination: safeHost(raw),
    operation: method === 'POST' ? 'HTTP POST' : 'HTTP GET',
  };
  return observe(details, async () => {
    const result = await run();
    details.status ??= result.status;
    return result;
  });
}
