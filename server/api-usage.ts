import type { Express } from 'express';
import { z } from 'zod';
import type {
  ApiUsageAction,
  ApiUsageBreakdownRow,
  ApiUsageProvider,
  ApiUsageSummary,
  ProviderUsageCard,
} from '../shared/api-usage';
import { assertCanAdd, searchLimit, searchRemaining } from './limits';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { HttpError } from './validation';
import { AiUnavailable } from './ai-dispatch';

/**
 * Tracks monthly consumption of external discovery & search APIs (Tavily, Google Places,
 * OpenRouter web search) and enforces admin-configured hard monthly stop caps so the
 * workspace stays inside free tiers and never incurs unexpected bills.
 */
export const DEFAULT_MONTHLY_CAPS: Record<ApiUsageProvider, number> = {
  tavily: 950,
  google_places: 950,
  openrouter_web: 0, // 0 = tracked, no hard stop by default
};

const PROVIDER_META: Record<
  ApiUsageProvider,
  { label: string; unit_label: string; free_tier_hint: string }
> = {
  tavily: {
    label: 'Tavily Web Search',
    unit_label: 'credits',
    free_tier_hint: 'Free tier: 1,000 credits/month (no credit card). Resets 1st of month.',
  },
  google_places: {
    label: 'Google Places API (New)',
    unit_label: 'requests',
    free_tier_hint:
      'Free tier: 1,000 requests/mo Global (or 7,000/mo India billing). Used only for No-Website design leads.',
  },
  openrouter_web: {
    label: 'OpenRouter Web Search (Fallback)',
    unit_label: 'searches',
    free_tier_hint:
      'Paid fallback (~$0.02/search) used only if Tavily is off or reaches its monthly cap.',
  },
};

export function installApiUsageSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      provider TEXT NOT NULL CHECK(provider IN ('tavily','google_places','openrouter_web')),
      action TEXT NOT NULL CHECK(action IN ('discovery','lead_research','signals','test')),
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      units INTEGER NOT NULL DEFAULT 1,
      actor TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS api_usage_month_provider
      ON api_usage_events(month, provider);
    CREATE INDEX IF NOT EXISTS api_usage_month_project
      ON api_usage_events(month, project_id);
  `);
  db.transaction(() => {
    const columns = db.prepare('PRAGMA table_info(api_usage_events)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'funding'))
      db.exec(
        "ALTER TABLE api_usage_events ADD COLUMN funding TEXT NOT NULL DEFAULT 'workspace' CHECK(funding IN ('workspace','project'))",
      );
    if (!columns.some((c) => c.name === 'pending'))
      db.exec('ALTER TABLE api_usage_events ADD COLUMN pending INTEGER NOT NULL DEFAULT 0');
    if (!columns.some((c) => c.name === 'execution_id'))
      db.exec('ALTER TABLE api_usage_events ADD COLUMN execution_id TEXT');
  }).immediate();
}

export function currentUsageMonth(date = new Date()): string {
  return date.toISOString().slice(0, 7); // YYYY-MM (UTC, matches Tavily & GCP reset)
}

const capSettingKey = (provider: ApiUsageProvider) => `api_cap_${provider}`;

export function getMonthlyCap(db: DB, provider: ApiUsageProvider): number {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(capSettingKey(provider)) as
    { value: string } | undefined;
  const parsed = Number(row?.value);
  const saved = Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_MONTHLY_CAPS[provider];
  const limit = searchLimit(db);
  return limit === undefined ? saved : Math.min(saved || Infinity, limit);
}

export function setMonthlyCap(db: DB, provider: ApiUsageProvider, cap: number) {
  db.prepare(
    'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(capSettingKey(provider), String(Math.max(0, Math.round(cap))));
}

export function getMonthlyUsage(
  db: DB,
  provider: ApiUsageProvider,
  month = currentUsageMonth(),
  clientProject: number | null = null,
): number {
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(units), 0) AS total FROM api_usage_events WHERE month=? AND provider=? AND funding=? AND (? IS NULL OR project_id=?)',
    )
    .get(
      month,
      provider,
      clientProject === null ? 'workspace' : 'project',
      clientProject,
      clientProject,
    ) as { total: number } | undefined;
  return Number(row?.total || 0);
}

/** Returns remaining credits/requests before the hard cap (null when cap is 0 / unlimited). */
export function remainingMonthlyBudget(
  db: DB,
  provider: ApiUsageProvider,
  month = currentUsageMonth(),
  clientProject: number | null = null,
): { used: number; cap: number; remaining: number | null; capped: boolean } {
  const used = getMonthlyUsage(db, provider, month, clientProject);
  if (clientProject !== null) return { used, cap: 0, remaining: null, capped: false };
  const cap = getMonthlyCap(db, provider);
  const available = searchRemaining(db, month);
  if (cap <= 0 && available === Infinity) return { used, cap: 0, remaining: null, capped: false };
  const remaining = Math.min(available, Math.max(0, cap - used));
  return { used, cap, remaining, capped: remaining <= 0 };
}

/** Throws 429 if spending `units` would exceed the configured monthly hard stop cap. */
export function assertWithinMonthlyCap(
  db: DB,
  provider: ApiUsageProvider,
  units = 1,
  funding: 'workspace' | 'project' = 'workspace',
): void {
  if (funding === 'project') return;
  const { used, cap } = remainingMonthlyBudget(db, provider);
  assertCanAdd(db, 'search_calls_month', units);
  if (cap > 0 && used + units > cap) {
    const meta = PROVIDER_META[provider];
    throw new HttpError(
      429,
      `${meta.label} monthly cap reached (${used}/${cap} ${meta.unit_label} used this month). Raise the cap in Workspace Settings → API Usage & Caps or wait for the 1st of next month.`,
    );
  }
}

export function canSpendWithinCap(
  db: DB,
  provider: ApiUsageProvider,
  units = 1,
  funding: 'workspace' | 'project' = 'workspace',
): boolean {
  if (funding === 'project') return true;
  const { used, cap } = remainingMonthlyBudget(db, provider);
  return searchRemaining(db) >= units && (cap <= 0 || used + units <= cap);
}

type ApiEvent = {
  funding?: 'workspace' | 'project';
  provider: ApiUsageProvider;
  action: ApiUsageAction;
  units?: number;
  projectId?: number | null;
  actor?: string;
  detail?: string;
};

export function recordApiUsage(db: DB, event: ApiEvent, pending = false, executionId?: string) {
  if (event.funding === 'project' && !event.projectId)
    throw new HttpError(409, 'Project required.');
  const units = Math.max(1, Math.round(event.units ?? 1));
  return db
    .prepare(
      `INSERT INTO api_usage_events (month,provider,action,project_id,units,actor,detail,created_at,pending,execution_id,funding)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      currentUsageMonth(),
      event.provider,
      event.action,
      event.projectId ?? null,
      units,
      (event.actor || '').slice(0, 120),
      (event.detail || '').slice(0, 200),
      now(),
      Number(pending),
      executionId ?? null,
      event.funding ?? 'workspace',
    ).lastInsertRowid;
}

// Charge the maximum up front in the same ledger used for provider and workspace caps.
// A crash or ambiguous failure retains the charge in the original UTC month.
export async function withApiReservation<T>(
  db: DB,
  event: ApiEvent,
  run: () => Promise<T>,
  approval?: { executionId: string; checkPrice: () => void },
  actualUnits?: (result: T) => number,
  attemptedUnits?: () => number,
): Promise<T> {
  const units = event.units ?? 1;
  const id = db
    .transaction(() => {
      assertWithinMonthlyCap(db, event.provider, units, event.funding);
      approval?.checkPrice();
      return recordApiUsage(db, event, true, approval?.executionId);
    })
    .immediate();
  let charged = units;
  try {
    const result = await run();
    if (actualUnits) charged = Math.max(1, Math.min(units, actualUnits(result)));
    return result;
  } catch (error) {
    // Only guard refusals prove that the next request never left the server.
    if (error instanceof AiUnavailable) charged = Math.min(units, attemptedUnits?.() ?? 0);
    throw error;
  } finally {
    if (charged === 0) db.prepare('DELETE FROM api_usage_events WHERE id=? AND pending=1').run(id);
    else
      db.prepare('UPDATE api_usage_events SET pending=0, units=? WHERE id=? AND pending=1').run(
        charged,
        id,
      );
  }
}

export function apiUsageSummary(db: DB, month = currentUsageMonth()): ApiUsageSummary {
  const providers: ProviderUsageCard[] = (
    ['tavily', 'google_places', 'openrouter_web'] as ApiUsageProvider[]
  ).map((provider) => {
    const meta = PROVIDER_META[provider];
    const { used, cap, remaining, capped } = remainingMonthlyBudget(db, provider, month);
    const percent = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
    return {
      provider,
      label: meta.label,
      unit_label: meta.unit_label,
      used,
      monthly_cap: cap,
      remaining,
      percent,
      capped,
      free_tier_hint: meta.free_tier_hint,
    };
  });

  const breakdown = db
    .prepare(
      `SELECT e.provider, e.action, e.project_id,
              COALESCE(p.name, 'Workspace') AS project_name,
              SUM(e.units) AS units,
              COUNT(*) AS calls
       FROM api_usage_events e
       LEFT JOIN projects p ON p.id = e.project_id
       WHERE e.month = ? AND e.funding='workspace'
       GROUP BY e.provider, e.action, e.project_id
       ORDER BY units DESC, e.provider ASC`,
    )
    .all(month) as ApiUsageBreakdownRow[];

  return { month, providers, breakdown };
}

const capUpdateSchema = z
  .object({
    tavily: z.number().int().min(0).max(1_000_000).optional(),
    google_places: z.number().int().min(0).max(1_000_000).optional(),
    openrouter_web: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export function installApiUsageRoutes(app: Express, deps: { db: DB }) {
  const { db } = deps;

  app.get('/api/settings/api-usage', adminOnly, (req, res) => {
    const rawMonth = typeof req.query.month === 'string' ? req.query.month.trim() : '';
    const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : currentUsageMonth();
    res.json(apiUsageSummary(db, month));
  });

  app.put('/api/settings/api-usage/caps', adminOnly, (req, res) => {
    const input = capUpdateSchema.parse(req.body ?? {});
    const changed: string[] = [];
    db.transaction(() => {
      for (const provider of ['tavily', 'google_places', 'openrouter_web'] as const) {
        if (input[provider] !== undefined) {
          setMonthlyCap(db, provider, input[provider]!);
          changed.push(`${provider}=${input[provider]}`);
        }
      }
      if (changed.length) {
        audit(
          db,
          null,
          req.user.name,
          'settings.api_caps_updated',
          'Updated monthly API caps: ' + changed.join(', '),
        );
      }
    })();
    res.json(apiUsageSummary(db));
  });
}
