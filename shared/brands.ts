import type { LeadServiceFit } from './types';
import type { BrandVoiceKit } from './brand-voice';

export interface Brand {
  id: number;
  name: string;
  services: string[];
  colour: string;
  sort_order: number;
  archived_at?: string | null;
  voice_kit?: BrandVoiceKit;
}

export interface BrandScoreComponents {
  fit: number;
  evidence: number;
  strength: number;
}

export interface BrandScore {
  brand_id: number;
  name: string;
  score: number;
  reason: string;
  services: string[];
  components: BrandScoreComponents;
}

export interface BrandSuggestionResult {
  brands: BrandScore[];
  suggested_brand_id: number | null;
  weak: boolean;
}

export interface BrandSuggestionResponse extends BrandSuggestionResult {
  brand_id: number | null;
  fixed: boolean;
}

export interface BrandScoreContext {
  best_service?: string;
  opportunity_summary?: string;
  score?: number | null;
  current?: boolean;
}

export interface ScoreBrandsInput {
  brands: ReadonlyArray<{
    id: number;
    name: string;
    sort_order: number;
    services: readonly string[];
    archived_at?: string | null;
  }>;
  service_fit: ReadonlyArray<{ category: string; fit: 'GOOD' | 'POSSIBLE' }>;
  best_service: string;
  opportunity_summary: string;
  score: number | null;
  current: boolean;
}

export interface LeadBrandInfo {
  in_use: number | null;
  suggested: number | null;
  weak: boolean;
  scores: BrandScore[];
}

export const defaultBrandColour = '#2f6f4e';
export const hexColourPattern = /^#[0-9a-fA-F]{6}$/;

const WEAK_THRESHOLD = 30;

function containsWholePhrase(text: string, phrase: string): boolean {
  const cleanPhrase = phrase.trim();
  if (!cleanPhrase || !text) return false;
  const escaped = cleanPhrase
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'i');
  return pattern.test(text);
}

/**
 * Scored brand suggestion (IMT v2 Phase 2.4):
 * Per active brand, three deterministic components adding to at most 100:
 * - Service fit (0..60): best rating among categories matching one of the brand's services
 *   (case-insensitive, trimmed): GOOD 60, POSSIBLE 35, none 0.
 * - Evidence (0..25): a brand service name appears as whole words in `best_service` (25),
 *   else in `opportunity_summary` (15), else 0.
 * - Strength (0..15): `round(15 * score / 100)` when `current`, else 0.
 * Ties go to the lower `sort_order` (then `id`). `weak` is true when the highest score is < 30.
 */
export function scoreBrands(input: ScoreBrandsInput): BrandSuggestionResult {
  const active = input.brands
    .filter((b) => !b.archived_at)
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);

  const fits = Array.isArray(input.service_fit) ? input.service_fit : [];
  const bestText = (input.best_service || '').trim();
  const summaryText = (input.opportunity_summary || '').trim();
  const strength =
    input.current && typeof input.score === 'number' && Number.isFinite(input.score)
      ? Math.round((15 * Math.max(0, Math.min(100, input.score))) / 100)
      : 0;

  const scored: BrandScore[] = active.map((brand) => {
    const services = Array.isArray(brand.services)
      ? brand.services.map((s) => s.trim()).filter(Boolean)
      : [];
    const serviceMap = new Map<string, string>();
    for (const svc of services) {
      const key = svc.toLowerCase();
      if (!serviceMap.has(key)) serviceMap.set(key, svc);
    }

    let bestFit: 'GOOD' | 'POSSIBLE' | null = null;
    let bestServiceName = '';
    for (const item of fits) {
      const key = typeof item?.category === 'string' ? item.category.trim().toLowerCase() : '';
      if (!key) continue;
      const matchedName = serviceMap.get(key);
      if (!matchedName) continue;
      if (item.fit === 'GOOD' && bestFit !== 'GOOD') {
        bestFit = 'GOOD';
        bestServiceName = matchedName;
      } else if (item.fit === 'POSSIBLE' && bestFit === null) {
        bestFit = 'POSSIBLE';
        bestServiceName = matchedName;
      }
    }

    const fit = bestFit === 'GOOD' ? 60 : bestFit === 'POSSIBLE' ? 35 : 0;
    const inBest = services.some((s) => containsWholePhrase(bestText, s));
    const inSummary = !inBest && services.some((s) => containsWholePhrase(summaryText, s));
    const evidence = inBest ? 25 : inSummary ? 15 : 0;
    const score = fit + evidence + strength;

    let reason =
      bestFit === 'GOOD'
        ? `${bestServiceName} fits well. The check rated it Good.`
        : bestFit === 'POSSIBLE'
          ? `${bestServiceName} could fit. The check rated it Possible.`
          : 'Nothing this brand offers matches what the check found.';
    if (evidence > 0) {
      reason += ' It is named in the opportunity summary.';
    }
    if (!input.current) {
      reason += ' The result is out of date. Check the company again.';
    }

    return {
      brand_id: brand.id,
      name: brand.name,
      score,
      reason,
      services,
      components: { fit, evidence, strength },
    };
  });

  if (!scored.length) {
    return { brands: [], suggested_brand_id: null, weak: true };
  }

  let winner = scored[0];
  for (let i = 1; i < scored.length; i++) {
    if (scored[i].score > winner.score) winner = scored[i];
  }

  return {
    brands: scored,
    suggested_brand_id: winner.brand_id,
    weak: winner.score < WEAK_THRESHOLD,
  };
}

/**
 * Scores each active brand using the Phase 2.4 scoring rule.
 * Ordered by `sort_order`, then `id`.
 */
export function brandScores(
  serviceFit: LeadServiceFit | undefined | null,
  brands: readonly Brand[],
  context?: BrandScoreContext,
): BrandScore[] {
  return scoreBrands({
    brands,
    service_fit: Array.isArray(serviceFit) ? serviceFit : [],
    best_service: context?.best_service ?? '',
    opportunity_summary: context?.opportunity_summary ?? '',
    score: context?.score ?? null,
    current: context?.current ?? false,
  }).brands;
}

/**
 * Highest-scoring active brand id. Ties (including all 0) go to the brand with the lower
 * `sort_order`, then `id`, so with nothing to go on the default brand is suggested.
 */
export function suggestedBrand(
  serviceFit: LeadServiceFit | undefined | null,
  brands: readonly Brand[],
  context?: BrandScoreContext,
): number | null {
  return scoreBrands({
    brands,
    service_fit: Array.isArray(serviceFit) ? serviceFit : [],
    best_service: context?.best_service ?? '',
    opportunity_summary: context?.opportunity_summary ?? '',
    score: context?.score ?? null,
    current: context?.current ?? false,
  }).suggested_brand_id;
}

/** Effective brand id for a company: chosen `brand_id` if set, otherwise the suggestion. */
export function effectiveBrand(
  lead: { brand_id?: number | null; service_fit?: LeadServiceFit },
  brands: readonly Brand[],
  context?: BrandScoreContext,
): number | null {
  if (lead.brand_id != null) return lead.brand_id;
  return suggestedBrand(lead.service_fit, brands, context);
}

/** Server-computed brand summary attached to lead payloads. */
export function leadBrandInfo(
  lead: { brand_id?: number | null; service_fit?: LeadServiceFit },
  brands: readonly Brand[],
  context?: BrandScoreContext,
): LeadBrandInfo {
  const result = scoreBrands({
    brands,
    service_fit: Array.isArray(lead.service_fit) ? lead.service_fit : [],
    best_service: context?.best_service ?? '',
    opportunity_summary: context?.opportunity_summary ?? '',
    score: context?.score ?? null,
    current: context?.current ?? false,
  });
  const in_use = lead.brand_id != null ? lead.brand_id : result.suggested_brand_id;
  return {
    in_use,
    suggested: result.suggested_brand_id,
    weak: result.weak,
    scores: result.brands,
  };
}
