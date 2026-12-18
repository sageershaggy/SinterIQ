import { z } from 'zod';
import {
  discoveryPlan,
  type DiscoveryProvider,
  type DiscoveryImportResponse,
  type SelectedDiscoveryRow,
} from '../../shared/discovery';
import { plannerDefaults } from '../../shared/cost-planner';
import type { Project, User } from '../../shared/types';
import { assertWithinMonthlyCap, remainingMonthlyBudget } from '../api-usage';
import { computeCostMicros, getAiPriceTable } from '../ai-cost';
import { websiteKey, type DB } from '../database';
import type { installDiscovery } from '../discovery';
import { findCrossProjectDomains } from '../duplicates';
import { safeWebsiteUrl } from '../enrich';
import { findDuplicate } from '../lead-import';
import { getInternalLead } from '../lead-query';
import { HttpError } from '../validation';
import { privacy, textMask } from './projections';

export type Discovery = ReturnType<typeof installDiscovery>;
export type CompanyContext = { db: DB; project: Project; user: User; clock: () => number };
const defaults = plannerDefaults();
const term = z.string().trim().min(1).max(120).optional();
export const searchInput = z.strictObject({
  company_id: z.int().positive().optional(),
  industry: term,
  place: term,
  size: term,
  services: term,
  max_results: z.union([z.literal(10), z.literal(20)]).optional(),
});
type Candidate = SelectedDiscoveryRow & { website: string; source_url: string };
export type Search = {
  kind: 'find_companies';
  query: string;
  input: { query: string; location: string; other_service: string; max_results: 10 | 20 };
  seed?: { id: number; created_at: string; revision: number };
  provider: DiscoveryProvider;
  units: number;
  remaining: number | null;
  api_usd: number | null;
  tokens: number;
  ai_micros: number | null;
  check_micros: number | null;
  check_tokens: number;
  results?: Candidate[];
  imported?: DiscoveryImportResponse;
  selected?: number[];
};

export function estimate(
  db: DB,
  model: string,
  name: 'Extra research' | 'Research + qualification',
  count: number,
) {
  const row = defaults.features.find((r) => r.name === name)!;
  const price = computeCostMicros(row.input, row.output, model, getAiPriceTable(db));
  return {
    tokens: (row.input + row.output) * count,
    ai_micros: price === null ? null : price * count,
  };
}

function apiCost(db: DB, provider: DiscoveryProvider) {
  const { used, remaining } = remainingMonthlyBudget(db, provider);
  const label = provider === 'tavily' ? 'Tavily basic searches' : 'Google Places requests';
  const price = defaults.features.find((f) => f.name === label)?.price;
  return {
    remaining,
    api_usd: provider === 'tavily' && used < defaults.credits ? 0 : (price ?? null),
  };
}
export function planSearch(
  ctx: CompanyContext & { companyId: number | null },
  args: z.infer<typeof searchInput>,
  provider: DiscoveryProvider,
  model: string,
): Search {
  const { db, project } = ctx;
  const id = args.company_id ?? ctx.companyId;
  const lead = id ? getInternalLead(db, project, id) : undefined;
  const mask = lead ? privacy(db, lead) : textMask(db);
  if (lead?.archived_at || ('person' in mask && mask.person))
    throw new HttpError(409, 'Choose a company record.');
  const clean = (s: string) => mask.clean(s).replace(/\s+/g, ' ').trim();
  const location = clean(args.place ?? [lead?.city, lead?.country].filter(Boolean).join(', '));
  const industry = clean(args.industry ?? lead?.industry ?? '');
  const size = clean(args.size ?? lead?.employee_count ?? '');
  const cited = lead
    ? db
        .prepare(
          "SELECT value FROM lead_research_citations WHERE project_id=? AND lead_id=? AND field='services' ORDER BY id DESC LIMIT 1",
        )
        .pluck()
        .get(project.id, lead.id)
    : undefined;
  const services = clean(args.services ?? (typeof cited === 'string' ? cited : ''));
  const niche = [industry, size && size + ' employees'].filter(Boolean).join(' ');
  const query = provider === 'google_places' ? [niche, services].filter(Boolean).join(' ') : niche;
  const other_service = provider === 'tavily' ? services : '';
  const [plan] = discoveryPlan([], other_service, query, [location], false, false);
  if (
    !location ||
    !(industry || services) ||
    !plan ||
    [location, query, services].some((s) => s.includes('[redacted]') || s.length > 120)
  )
    throw new HttpError(400, 'Give a short business type and location without personal details.');
  const check = estimate(db, model, 'Research + qualification', 1);
  return {
    kind: 'find_companies',
    query: plan.query,
    provider,
    input: {
      query,
      location,
      other_service,
      max_results: provider === 'google_places' ? 20 : (args.max_results ?? 20),
    },
    seed: lead ? { id: lead.id, created_at: lead.created_at, revision: lead.revision } : undefined,
    units: 1,
    ...apiCost(db, provider),
    tokens: 0,
    ai_micros: 0,
    check_micros: check.ai_micros,
    check_tokens: check.tokens,
  };
}

export function checkSeed({ db, project }: CompanyContext, search: Search) {
  if (search.seed) {
    const lead = getInternalLead(db, project, search.seed.id);
    if (
      lead.archived_at ||
      lead.created_at !== search.seed.created_at ||
      lead.revision !== search.seed.revision
    )
      throw new HttpError(409, 'The company changed. Ask again.');
  }
}

// The provider ledger is written when a search returns. Include outstanding assistant
// calls when checking whether the last monthly credit is still available.
const pending = new WeakMap<DB, Map<DiscoveryProvider, number>>();
export async function discover(ctx: CompanyContext, search: Search, ops: Discovery) {
  const { db, project, user } = ctx;
  checkSeed(ctx, search);
  if (ops.provider() !== search.provider)
    throw new HttpError(409, 'Check the discovery provider in Settings and ask again.');
  const counts = pending.get(db) ?? new Map<DiscoveryProvider, number>();
  const waiting = counts.get(search.provider) ?? 0;
  assertWithinMonthlyCap(db, search.provider, search.units + waiting);
  const current = apiCost(db, search.provider);
  if (current.api_usd !== search.api_usd)
    throw new HttpError(409, 'The search cost changed. Ask again.');
  pending.set(db, counts);
  counts.set(search.provider, waiting + search.units);
  const sources = new Map<string, string>();
  let response;
  try {
    response = await ops.preview(project, user, search.input, (site, page) =>
      sources.set(site, page),
    );
  } finally {
    counts.set(search.provider, counts.get(search.provider)! - search.units);
  }
  if (!('candidates' in response) || response.provider !== search.provider)
    throw new HttpError(409, 'Search unavailable.');
  search.remaining = response.usage!.remaining;
  search.units = response.credits_used!;
  // Do not persist phone numbers, snippets, or any other project's identity in the card.
  search.results = response.candidates
    .slice(0, search.input.max_results)
    .map(
      ({
        place_id,
        name,
        website,
        city,
        country,
        industry,
        rating,
        review_count,
        google_maps_url,
      }) => ({
        place_id,
        name,
        source_url: safeWebsiteUrl(sources.get(website) ?? (google_maps_url || website)),
        website: safeWebsiteUrl(website),
        city,
        country,
        industry,
        rating,
        review_count,
        google_maps_url,
      }),
    );
}

export function searchCard(db: DB, projectId: number, user: User, search: Search) {
  const { results, seed, input, ...summary } = search;
  const other = findCrossProjectDomains(
    db,
    user,
    projectId,
    results?.map((c) => websiteKey(c.website)) ?? [],
  );
  return {
    ...summary,
    remaining: remainingMonthlyBudget(db, search.provider).remaining,
    max_results: input.max_results,
    results: results?.map((c) => ({
      name: c.name,
      source_url: c.source_url,
      website: c.website,
      industry: c.industry,
      city: c.city,
      country: c.country,
      duplicate: !!findDuplicate(db, projectId, c),
      elsewhere: other.has(websiteKey(c.website)),
    })),
  };
}

export function importSelection(
  ctx: CompanyContext,
  search: Search,
  ops: Discovery,
  raw: unknown,
  left: number,
) {
  const { db, project, user } = ctx;
  const { selected, qualify } = z
    .strictObject({
      selected: z.array(z.int().nonnegative()).min(1).max(20),
      qualify: z.boolean().default(false),
    })
    .parse(raw);
  if (new Set(selected).size !== selected.length)
    throw new HttpError(400, 'Choose each result once.');
  const leads = selected.map((index) => {
    const c = search.results?.[index];
    if (!c || findDuplicate(db, project.id, c))
      throw new HttpError(409, 'Check the selection. A company is unavailable or already here.');
    const { source_url, ...candidate } = c;
    return candidate;
  });
  if (qualify && search.check_tokens * leads.length > left)
    throw new HttpError(409, 'Not enough assistant tokens this month for these checks.');
  search.selected = selected;
  search.imported = ops.importSelected(project, user, { leads, qualify });
}
