import { context, createContextKey, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { Generate } from './ai';
import type { TavilySearchFn } from './tavily';
import { tracer } from './request-telemetry';

type Details = {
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
  started_at: string;
  duration_ms: number;
  ok: boolean;
};
type Sink = (event: Operation, payload?: () => unknown) => void;
const key = createContextKey('imt.project.operations');
export function withOperations(sink: Sink, next: () => void) {
  context.with(context.active().setValue(key, sink), next);
}
async function observe<T>(
  details: Details,
  run: () => Promise<T>,
  payload?: (result: T) => unknown,
): Promise<T> {
  const sink = context.active().getValue(key) as Sink | undefined;
  if (!sink) return run();
  const started_at = new Date().toISOString();
  const start = performance.now();
  return tracer.startActiveSpan(details.operation, { kind: SpanKind.CLIENT }, async (span) => {
    let ok = false;
    let result: T;
    try {
      result = await run();
      ok = !details.status || details.status < 400;
      return result;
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
            started_at,
            duration_ms: Math.round(performance.now() - start),
            ok,
          },
          ok && payload ? () => payload(result) : undefined,
        );
      } catch {
        /* Telemetry must never fail a provider request. */
      }
    }
  });
}
export function traceGeneration(base: Generate): Generate {
  return (config, system, input, options) => {
    const operation = system.startsWith('Plan short public web searches')
      ? 'Search templates'
      : system.startsWith('Screen possible buyers')
        ? 'Buyer screening'
        : system.startsWith('Independently verify buyer signals')
          ? 'Evidence verification'
          : 'AI generation';
    const details: Details = {
      operation,
      model: config.model,
      provider: config.preset || config.provider,
    };
    return observe(
      details,
      () =>
        base(config, system, input, {
          ...options,
          onUsage(usage) {
            details.input_tokens = (details.input_tokens ?? 0) + usage.input_tokens;
            details.output_tokens = (details.output_tokens ?? 0) + usage.output_tokens;
            options?.onUsage?.(usage);
          },
        }),
      operation === 'AI generation' ? undefined : (result) => ({ system, input, result }),
    );
  };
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
export function traceSearch(search: TavilySearchFn): TavilySearchFn {
  return (params) => {
    const details: Details = { operation: 'Tavily search', provider: 'tavily' };
    return observe(
      details,
      async () => {
        const hits = await search(params);
        details.units = 1;
        return hits;
      },
      (hits) => ({
        input: { query: params.query },
        result: hits.map((hit) => ({ domain: new URL(hit.url).hostname })),
      }),
    );
  };
}
export function traceNetwork<T extends { status: number }>(method: string, run: () => Promise<T>) {
  const details: Details = { operation: method === 'POST' ? 'HTTP POST' : 'HTTP GET' };
  return observe(details, async () => {
    const result = await run();
    details.status = result.status;
    return result;
  });
}
