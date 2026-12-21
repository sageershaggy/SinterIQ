import { fundingOf, guardConfig } from './ai-dispatch';
import type { AiFunding } from '../shared/ai-cost';
import { z } from 'zod';
import type { DB } from './database';
import type { AiConfig, Generate, GenerateOptions } from './ai';
import { HttpError } from './validation';

const limit = z.number().int().nonnegative().safe().optional();
const domain = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const plan = z.object({
  seats: limit,
  projects: limit,
  mailboxes: limit,
  ai_tokens_month: limit,
  screenings_month: limit,
  search_calls_month: limit,
  features: z.object({ whatsapp:z.boolean().optional(), extension:z.boolean().optional() }).strict().optional(),
  blocked_sender_domains: z.array(domain).max(200).optional(),
}).strict();
type Limits = z.infer<typeof plan>;
const plans = new WeakMap<DB, Limits>();

export function parseLimits(raw: string | undefined): Limits | undefined {
  if (raw === undefined) return undefined;
  try {
    return plan.parse(JSON.parse(raw));
  } catch {
    throw new Error('Invalid INNOVISTA_LIMITS.');
  }
}

export function initialDomains(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const result = z.array(domain).safeParse(raw.split(','));
  if (!result.success) throw new Error('Invalid INNOVISTA_SIGNUP_DOMAINS.');
  return [...new Set(result.data)];
}

export function installLimits(db: DB, limits: Limits | undefined) {
  if (limits) plans.set(db, limits);
  // The counters survive project deletion. Run totals alone do not distinguish
  // who paid or include failed generations, and can disappear with a project.
  db.exec(`CREATE TABLE IF NOT EXISTS install_usage (
    month TEXT PRIMARY KEY, ai_tokens_month INTEGER NOT NULL DEFAULT 0,
    screenings_month INTEGER NOT NULL DEFAULT 0
  )`);
}

export function hasPlan(db: DB) { return plans.has(db); }
export function enabled(db: DB, feature: 'whatsapp'|'extension') {
  return plans.get(db)?.features?.[feature] !== false;
}

export function assertSenderAllowed(db: DB, email: string) {
  const host = email.slice(email.lastIndexOf('@')+1).trim().toLowerCase().replace(/\.$/,'');
  if (plans.get(db)?.blocked_sender_domains?.some((d)=>host===d || host.endsWith('.'+d)))
    throw new HttpError(400, 'Use your own domain.');
}

const counts = {
  seats: 'SELECT COUNT(*) FROM accounts WHERE active=1 AND removed_at IS NULL',
  projects: 'SELECT COUNT(*) FROM projects',
  mailboxes: 'SELECT COUNT(*) FROM mailboxes',
};
const labels = {
  seats: ['person','people'],
  projects: ['project','projects'],
  mailboxes: ['mailbox','mailboxes'],
  screenings_month: ['screening this month','screenings this month'],
  ai_tokens_month: ['AI token this month','AI tokens this month'],
  search_calls_month: ['search call this month','search calls this month'],
};
type Resource = keyof typeof labels;
const month = () => new Date().toISOString().slice(0,7);

function used(db:DB, key: Resource, period = month()): number {
  if (key === 'search_calls_month')
    return Number(
      db
        .prepare(
          "SELECT COALESCE(SUM(units),0) FROM api_usage_events WHERE funding='workspace' AND month=?",
        )
        .pluck()
        .get(period),
    );
  if (key === 'screenings_month' || key === 'ai_tokens_month')
    return Number(db.prepare('SELECT '+key+' FROM install_usage WHERE month=?').pluck().get(period) ?? 0);
  return Number(db.prepare(counts[key]).pluck().get());
}

export function limitsFor(db: DB) {
  const config = plans.get(db);
  return (Object.keys(labels) as Resource[]).flatMap((key) => {
    const limit = config?.[key];
    return limit === undefined ? [] : [{key,limit,used:used(db,key)}];
  });
}

export function assertCanAdd(db: DB, key: Resource, amount = 1) {
  const cap = plans.get(db)?.[key];
  if (cap !== undefined && used(db,key)+amount>cap)
    throw new HttpError(409, 'Your plan includes '+cap+' '+labels[key][cap===1?0:1]+'.');
}

export function searchLimit(db: DB) { return plans.get(db)?.search_calls_month; }
export function searchRemaining(db:DB, period=month()) {
  const cap = searchLimit(db);
  return cap===undefined ? Infinity : Math.max(0,cap-used(db,'search_calls_month',period));
}

function record(db: DB, key: 'screenings_month'|'ai_tokens_month', amount: number, period=month()) {
  db.prepare(`INSERT INTO install_usage(month,${key}) VALUES (?,?)
    ON CONFLICT(month) DO UPDATE SET ${key}=${key}+excluded.${key}`).run(period,amount);
}

// One distinct, non-cached import screen request. Reserve before the provider
// call, so a second tab cannot reuse the same last allowance.
export function claimScreening(db: DB, funding: AiFunding = 'workspace') {
  if (funding !== 'workspace') return;
  db.transaction(()=>{
    assertCanAdd(db,'screenings_month');
    record(db,'screenings_month',1);
  }).immediate();
}

export function assertWithinAiAllowance(db: DB, config: AiConfig) {
  if (config.source === 'environment' && fundingOf(config) === 'workspace')
    assertCanAdd(db,'ai_tokens_month');
}

const queues = new WeakMap<DB, Set<() => void>>();
/** `signal` lets a waiting caller (Stop) leave the queue at once with `abortError`. */
type QueueTimeout = { ms: number; error: Error; signal?: AbortSignal; abortError?: Error };

// A waiter must be removable even if the current provider call never returns.
async function queued<T>(db: DB, run: () => Promise<T>, timeout?: QueueTimeout): Promise<T> {
  const queue = queues.get(db) ?? new Set<() => void>();
  if (!queues.has(db)) {
    queues.set(db, queue);
    await Promise.resolve();
  } else {
    const signal = timeout?.signal;
    const aborted = () => timeout?.abortError ?? new Error('cancelled');
    if (signal?.aborted) throw aborted();
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        clearTimeout(timer);
        queue.delete(start);
        reject(aborted());
      };
      const timer = timeout && setTimeout(() => {
        signal?.removeEventListener('abort', leave);
        queue.delete(start);
        reject(timeout.error);
      }, timeout.ms);
      signal?.addEventListener('abort', leave, { once: true });
      queue.add(start);
    });
  }
  try {
    return await run();
  } finally {
    const next = queue.values().next().value;
    if (next) {
      queue.delete(next);
      next();
    } else queues.delete(db);
  }
}

type OnUsage = NonNullable<GenerateOptions['onUsage']>;
export function guardAiCall<T>(
  db: DB, config: AiConfig, call: (onUsage: OnUsage) => Promise<T>, timeout?: QueueTimeout,
): Promise<T> {
  if (config.source !== 'environment' || fundingOf(config) !== 'workspace') return call(() => {});
  const run = async () => {
    assertWithinAiAllowance(db,config);
    const period = month();
    return call((usage) => {
      const tokens = usage.input_tokens + usage.output_tokens;
      if (Number.isSafeInteger(tokens) && tokens>0) record(db,'ai_tokens_month',tokens,period);
    });
  };
  return plans.get(db)?.ai_tokens_month === undefined ? run() : queued(db, run, timeout);
}

const guarded = new WeakSet<Generate>();
// One provider call at a time for a capped platform key. Token use is known
// when the provider replies, so the final call may cross the allowance.
export function guardGeneration(db: DB, base: Generate): Generate {
  if (guarded.has(base)) return base;
  const call: Generate = async (config, system, input, options) => {
    if (config.source !== 'environment') {
      guardConfig(config);
      return base(config, system, input, options);
    }
    return guardAiCall(db, config, (onUsage) => {
      guardConfig(config);
      return base(config, system, input, {
        ...options,
        onUsage: (usage) => {
          onUsage(usage);
          options?.onUsage?.(usage);
        },
      });
    });
  };
  guarded.add(call);
  return call;
}
