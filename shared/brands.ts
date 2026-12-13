import type { LeadServiceFit } from './types';

export interface Brand {
  id: number;
  name: string;
  services: string[];
  colour: string;
  sort_order: number;
  archived_at?: string | null;
}

export interface BrandScore {
  brand_id: number;
  score: number;
  matched: string[];
}

export interface LeadBrandInfo {
  in_use: number | null;
  suggested: number | null;
  scores: BrandScore[];
}

export const defaultBrandColour = '#2f6f4e';
export const hexColourPattern = /^#[0-9a-fA-F]{6}$/;

/**
 * Phase 1 brand match rule:
 * - For each active brand, `matched` is the lead's service-fit categories whose name equals one of
 *   the brand's services, compared trimmed and case-insensitively.
 * - `score` = 100 if any matched category is GOOD, 60 if only POSSIBLE ones match, 0 otherwise.
 * - Ordered by `sort_order`, then `id`.
 */
export function brandScores(
  serviceFit: LeadServiceFit | undefined | null,
  brands: readonly Brand[],
): BrandScore[] {
  const active = brands
    .filter((b) => !b.archived_at)
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const fits = Array.isArray(serviceFit) ? serviceFit : [];
  return active.map((brand) => {
    const serviceSet = new Set(
      brand.services.map((s) => s.trim().toLowerCase()).filter(Boolean),
    );
    const matched: string[] = [];
    const seen = new Set<string>();
    let hasGood = false;
    let hasPossible = false;
    for (const item of fits) {
      const trimmed = item.category.trim();
      const key = trimmed.toLowerCase();
      if (!key || !serviceSet.has(key)) continue;
      if (!seen.has(key)) {
        seen.add(key);
        matched.push(trimmed);
      }
      if (item.fit === 'GOOD') hasGood = true;
      else if (item.fit === 'POSSIBLE') hasPossible = true;
    }
    const score = hasGood ? 100 : hasPossible ? 60 : 0;
    return { brand_id: brand.id, score, matched };
  });
}

/**
 * Highest-scoring active brand id. Ties (including all 0) go to the brand with the lower
 * `sort_order`, then `id`, so with nothing to go on the default brand is suggested.
 */
export function suggestedBrand(
  serviceFit: LeadServiceFit | undefined | null,
  brands: readonly Brand[],
): number | null {
  const scores = brandScores(serviceFit, brands);
  if (!scores.length) return null;
  let best = scores[0];
  for (let i = 1; i < scores.length; i++) {
    if (scores[i].score > best.score) best = scores[i];
  }
  return best.brand_id;
}

/** Effective brand id for a company: chosen `brand_id` if set, otherwise the suggestion. */
export function effectiveBrand(
  lead: { brand_id?: number | null; service_fit?: LeadServiceFit },
  brands: readonly Brand[],
): number | null {
  if (lead.brand_id != null) return lead.brand_id;
  return suggestedBrand(lead.service_fit, brands);
}

/** Server-computed brand summary attached to lead payloads. */
export function leadBrandInfo(
  lead: { brand_id?: number | null; service_fit?: LeadServiceFit },
  brands: readonly Brand[],
): LeadBrandInfo {
  const scores = brandScores(lead.service_fit, brands);
  let suggested: number | null = null;
  if (scores.length) {
    let best = scores[0];
    for (let i = 1; i < scores.length; i++) {
      if (scores[i].score > best.score) best = scores[i];
    }
    suggested = best.brand_id;
  }
  const in_use = lead.brand_id != null ? lead.brand_id : suggested;
  return { in_use, suggested, scores };
}
