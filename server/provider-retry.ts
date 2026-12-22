import { setTimeout as sleep } from 'node:timers/promises';
import { providerBusyMessage } from '../shared/provider-busy';
import { HttpError, providerErrorCode, providerQuota, providerRateLimit } from './validation';
import { AiUnavailable, contextOf, guardConfig } from './ai-dispatch';
import type { Generate } from './ai';

export class ProviderBusy extends HttpError {
  constructor(
    readonly reset = Date.now() + 60_000,
    readonly specified = false,
  ) {
    super(429, providerBusyMessage(reset));
  }
}

type ResetHeaders = Record<string, string | string[] | undefined> | Headers;
function resetTime(headers: ResetHeaders, now: number) {
  function parse(value: string, retry: boolean) {
    if (/^\d+(\.\d+)?$/.test(value)) {
      const n = Number(value);
      if (!retry && n >= 1e9) return n >= 1e12 ? n : n * 1000;
      return now + n * 1000;
    }
    // OpenAI supplies durations such as 1m2.5s for requests and tokens.
    if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h))+$/.test(value)) {
      const scale: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000 };
      let duration = 0;
      for (const [, n, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g))
        duration += Number(n) * scale[unit];
      return now + duration;
    }
    return Date.parse(value);
  }
  const entries = headers instanceof Headers ? headers.entries() : Object.entries(headers);
  let reset = now;
  for (const [name, value] of entries) {
    if (!/^(retry-after|(?:x-)?ratelimit-reset(?:-requests|-tokens)?)$/i.test(name)) continue;
    for (const field of Array.isArray(value) ? value : [value]) {
      if (!field) continue;
      const time = Math.ceil(parse(field.trim(), name.toLowerCase() === 'retry-after'));
      if (time > reset && Number.isFinite(new Date(time).getTime())) reset = time;
    }
  }
  return reset > now ? reset : undefined;
}

export function providerLimit(
  status: number | undefined,
  message: string,
  headers: ResetHeaders = {},
) {
  // Prefer the provider's machine-readable code. A minute-based limit can
  // mention quota in the explanation even when billing is healthy.
  const code = providerErrorCode(message);
  const temporary = code === 'rate_limit_exceeded' ||
    /per[ _-]?minute|per[ _-]?second|retry in \d|rate[_ -]limit/i.test(message);
  if (
    status === 402 ||
    code === 'insufficient_quota' ||
    (!code && (/insufficient[_ ]quota|out of credits|billing[_ ]hard[_ ]limit/i.test(message) ||
      (!temporary && /quota[_ ](?:exhausted|exceeded)|exceeded your current quota/i.test(message))))
  )
    return new HttpError(502, providerQuota);
  if (status !== 429 && !/too many requests|rate[_ -]limit|resource_exhausted/i.test(message))
    return;
  const reset = resetTime(headers, Date.now());
  return new ProviderBusy(reset, reset !== undefined);
}

export function isProviderLimit(error: unknown) {
  return error instanceof ProviderBusy ||
    (error instanceof HttpError && error.message.endsWith(providerQuota));
}

export function retryChecks(base: Generate, dnaDiscovery = false): Generate {
  return async (config, system, input, options) => {
    const researchForCheck = options.op === 'research' &&
      (dnaDiscovery || contextOf(config)?.op === 'qualification');
    if (
      config.provider === 'agy' ||
      (!researchForCheck && !['dna', 'qualification'].includes(options.op))
    )
      return base(config, system, input, options);
    for (let attempt = 0; ; attempt++) {
      try {
        return await base(config, system, input, options);
      } catch (error) {
        if (error instanceof AiUnavailable || !(error instanceof Error)) throw error;
        if (error instanceof HttpError && error.message.endsWith(providerQuota)) throw error;
        const e = error as Error & { status?: number; headers?: ResetHeaders };
        const busy =
          error instanceof ProviderBusy
            ? error
            : error instanceof HttpError && error.message.endsWith(providerRateLimit)
              ? new ProviderBusy()
              : providerLimit(e.status, e.message, e.headers);
        if (!(busy instanceof ProviderBusy)) throw busy ?? error;
        if (attempt >= 2) throw busy;
        const wait = Math.max(500 * 2 ** attempt, busy.specified ? busy.reset - Date.now() : 0);
        // Long cooldowns belong to the durable queue, outside the live request deadline.
        if (wait > 15000) throw busy;
        const signal = contextOf(config)?.jobToken?.signal;
        try {
          await sleep(wait + Math.ceil(Math.random() * 250), undefined, { signal });
        } catch (error) {
          if (signal?.aborted) guardConfig(config);
          throw error;
        }
        guardConfig(config);
        options.beforeRetry?.();
      }
    }
  };
}
