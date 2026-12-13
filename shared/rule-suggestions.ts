export const suggestionKinds = ['CRITERION', 'EXCLUSION'] as const;
export type SuggestionKind = (typeof suggestionKinds)[number];

export const suggestionBases = ['WON_VS_LOST', 'REPLIED_VS_NOT_A_FIT'] as const;
export type SuggestionBasis = (typeof suggestionBases)[number];

export const suggestionStatuses = ['PENDING', 'APPROVED', 'DISMISSED', 'STALE'] as const;
export type SuggestionStatus = (typeof suggestionStatuses)[number];

export const MIN_PER_SIDE = 5;
export const MIN_WITH = 4;
export const CRITERION_SHARE = 0.7;
export const LIFT = 2;
export const EXCLUSION_SHARE = 0.85;
export const EXCLUSION_MIN_NEGATIVES = 6;
export const EXCLUSION_MAX_POSITIVE_RATE = 0.1;
export const MAX_SUGGESTIONS_PER_BASIS = 10;
export const MAX_EXAMPLE_LEADS = 20;

export type EmployeeBand = '1-10' | '11-50' | '51-200' | '201-1000' | '1000+';

export interface FeatureLeadRow {
  country: string;
  industry: string;
  employee_count: string;
  service_fit: string;
}

export interface ScoredLead {
  id: number;
  grp: 'P' | 'N';
  features: Set<string>;
  labels?: Map<string, string>;
}

export interface ScoredCandidate {
  kind: SuggestionKind;
  feature_key: string;
  rule_text: string;
  with_positive: number;
  total_positive: number;
  with_negative: number;
  total_negative: number;
  positive_ids: number[];
  negative_ids: number[];
  lift: number;
}

export interface RuleSuggestionBasisSummary {
  basis: SuggestionBasis;
  positive: number;
  negative: number;
  ready: boolean;
  need_per_side: number;
}

export interface RuleSuggestionCompany {
  id: number;
  name: string;
}

export interface RuleSuggestionItem {
  id: number;
  kind: SuggestionKind;
  basis: SuggestionBasis;
  feature_key: string;
  rule_text: string;
  with_positive: number;
  total_positive: number;
  with_negative: number;
  total_negative: number;
  companies: {
    positive: RuleSuggestionCompany[];
    negative: RuleSuggestionCompany[];
  };
  status: SuggestionStatus;
}

export interface RuleSuggestionsResponse {
  bases: RuleSuggestionBasisSummary[];
  items: RuleSuggestionItem[];
}

export interface SkippedRuleSuggestion {
  id: number;
  kind: SuggestionKind;
  rule_text: string;
  reason: string;
}

export interface ApproveSuggestionsResponse {
  project: import('./types').Project;
  approved: number;
  skipped: SkippedRuleSuggestion[];
}

export interface TrainingImpactEstimate {
  runs: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
}

export interface TrainingImpact {
  will_become_out_of_date: number;
  already_out_of_date: number;
  past_qualified: number;
  rules_added: {
    criteria: number;
    exclusions: number;
  };
  criteria_before: number;
  criteria_after: number;
  estimate: TrainingImpactEstimate;
}

export interface TrainingVersionAddedRule {
  suggestion_id: number;
  kind: SuggestionKind;
  rule_text: string;
}

export function normalizeRuleText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function employeeBand(employeeCount: string): EmployeeBand | null {
  const cleaned = (employeeCount || '').replace(/,/g, '');
  const match = cleaned.match(/\d+/);
  if (!match) return null;
  const n = Number.parseInt(match[0], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n <= 10) return '1-10';
  if (n <= 50) return '11-50';
  if (n <= 200) return '51-200';
  if (n <= 1000) return '201-1000';
  return '1000+';
}

function cleanHealthLine(line: string): string {
  return line
    .replace(/\d+/g, '')
    .replace(/\s+([.,;!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseServiceCategories(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const categories: string[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const category = (entry as { category?: unknown }).category;
      const fit = (entry as { fit?: unknown }).fit;
      if (typeof category !== 'string') continue;
      if (fit !== undefined && fit !== 'GOOD' && fit !== 'POSSIBLE') continue;
      const trimmed = category.trim().replace(/\s+/g, ' ');
      if (trimmed) categories.push(trimmed);
    }
    return categories;
  } catch {
    return [];
  }
}

export function extractFeaturesWithLabels(
  row: FeatureLeadRow,
  healthLines: readonly string[] = [],
): { features: Set<string>; labels: Map<string, string> } {
  const features = new Set<string>();
  const labels = new Map<string, string>();

  const country = (row.country || '').trim().replace(/\s+/g, ' ');
  if (country.length >= 2 && country.length <= 120) {
    const key = 'country:' + country.toLowerCase();
    features.add(key);
    labels.set(key, country);
  }

  const industry = (row.industry || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (industry.length >= 3 && industry.length <= 60) {
    const key = 'industry:' + industry;
    features.add(key);
    labels.set(key, industry);
  }

  const band = employeeBand(row.employee_count);
  if (band) {
    const key = 'band:' + band;
    features.add(key);
    labels.set(key, band);
  }

  for (const category of parseServiceCategories(row.service_fit)) {
    const key = 'service:' + category.toLowerCase();
    features.add(key);
    if (!labels.has(key)) labels.set(key, category);
  }

  for (const rawLine of healthLines) {
    const cleaned = cleanHealthLine(rawLine);
    if (!cleaned) continue;
    const key = 'health:' + cleaned.toLowerCase();
    features.add(key);
    if (!labels.has(key)) labels.set(key, cleaned);
  }

  return { features, labels };
}

export function featuresOf(
  row: FeatureLeadRow,
  healthLines: readonly string[] = [],
): Set<string> {
  return extractFeaturesWithLabels(row, healthLines).features;
}

function titleCase(value: string): string {
  return value.replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

export function formatRuleSentence(featureKey: string, label?: string): string {
  const colon = featureKey.indexOf(':');
  const prefix = colon >= 0 ? featureKey.slice(0, colon) : '';
  const body = colon >= 0 ? featureKey.slice(colon + 1) : featureKey;

  let sentence: string;
  switch (prefix) {
    case 'country': {
      const display = label && /[A-Z]/.test(label) ? label : titleCase(label || body);
      sentence = `The company is based in ${display}.`;
      break;
    }
    case 'industry': {
      sentence = `The company works in the ${body} industry.`;
      break;
    }
    case 'band': {
      sentence = `The company has ${body} employees.`;
      break;
    }
    case 'service': {
      const display = (label || body).trim();
      sentence = `The company is a good fit for ${display}.`;
      break;
    }
    case 'health': {
      const display = (label || body).replace(/\.+$/, '').trim();
      sentence = `The company's website shows: ${display}.`;
      break;
    }
    default: {
      sentence = body;
    }
  }
  return sentence.replace(/[\r\n]+/g, ' ').trim().slice(0, 800);
}

export function scoreBasis(
  leads: readonly ScoredLead[],
  options: {
    shouldSkip?: (candidate: {
      kind: SuggestionKind;
      feature_key: string;
      rule_text: string;
      total_positive: number;
      total_negative: number;
    }) => boolean;
  } = {},
): {
  positive: number;
  negative: number;
  ready: boolean;
  candidates: ScoredCandidate[];
} {
  let totalPositive = 0;
  let totalNegative = 0;
  for (const lead of leads) {
    if (lead.grp === 'P') totalPositive += 1;
    else totalNegative += 1;
  }
  const ready = totalPositive >= MIN_PER_SIDE && totalNegative >= MIN_PER_SIDE;
  if (!ready) {
    return { positive: totalPositive, negative: totalNegative, ready: false, candidates: [] };
  }

  const buckets = new Map<
    string,
    {
      positiveIds: number[];
      negativeIds: number[];
      labelCounts: Map<string, number>;
    }
  >();

  for (const lead of leads) {
    for (const key of lead.features) {
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { positiveIds: [], negativeIds: [], labelCounts: new Map() };
        buckets.set(key, bucket);
      }
      if (lead.grp === 'P') bucket.positiveIds.push(lead.id);
      else bucket.negativeIds.push(lead.id);

      const label = lead.labels?.get(key);
      if (label) {
        bucket.labelCounts.set(label, (bucket.labelCounts.get(label) ?? 0) + 1);
      }
    }
  }

  const criterionPct = Math.round(CRITERION_SHARE * 100);
  const exclusionPct = Math.round(EXCLUSION_SHARE * 100);
  const exclusionMaxPosPct = Math.round(EXCLUSION_MAX_POSITIVE_RATE * 100);

  const candidates: ScoredCandidate[] = [];
  for (const [featureKey, bucket] of buckets) {
    const withPositive = bucket.positiveIds.length;
    const withNegative = bucket.negativeIds.length;
    const withTotal = withPositive + withNegative;
    if (withTotal < MIN_WITH) continue;

    let kind: SuggestionKind | null = null;
    let lift = 0;

    if (
      withPositive * 100 >= criterionPct * withTotal &&
      withPositive * totalNegative >= LIFT * withNegative * totalPositive
    ) {
      kind = 'CRITERION';
      lift =
        withNegative === 0
          ? Infinity
          : withPositive / totalPositive / (withNegative / totalNegative);
    } else if (
      withNegative >= EXCLUSION_MIN_NEGATIVES &&
      withNegative * 100 >= exclusionPct * withTotal &&
      withPositive * 100 <= exclusionMaxPosPct * totalPositive
    ) {
      kind = 'EXCLUSION';
      lift =
        withPositive === 0
          ? Infinity
          : withNegative / totalNegative / (withPositive / totalPositive);
    }

    if (!kind) continue;

    // Choose the most frequent display label (preferring mixed-case forms on ties).
    let bestLabel: string | undefined;
    let bestCount = -1;
    for (const [label, count] of bucket.labelCounts) {
      const hasUpper = /[A-Z]/.test(label);
      const bestHasUpper = bestLabel ? /[A-Z]/.test(bestLabel) : false;
      if (count > bestCount || (count === bestCount && hasUpper && !bestHasUpper)) {
        bestLabel = label;
        bestCount = count;
      }
    }

    const ruleText = formatRuleSentence(featureKey, bestLabel);
    if (
      options.shouldSkip?.({
        kind,
        feature_key: featureKey,
        rule_text: ruleText,
        total_positive: totalPositive,
        total_negative: totalNegative,
      })
    ) {
      continue;
    }

    candidates.push({
      kind,
      feature_key: featureKey,
      rule_text: ruleText,
      with_positive: withPositive,
      total_positive: totalPositive,
      with_negative: withNegative,
      total_negative: totalNegative,
      positive_ids: bucket.positiveIds.slice(0, MAX_EXAMPLE_LEADS),
      negative_ids: bucket.negativeIds.slice(0, MAX_EXAMPLE_LEADS),
      lift,
    });
  }

  candidates.sort((a, b) => {
    const withDiff = b.with_positive + b.with_negative - (a.with_positive + a.with_negative);
    if (withDiff !== 0) return withDiff;
    if (a.lift !== b.lift) {
      if (!Number.isFinite(b.lift)) return 1;
      if (!Number.isFinite(a.lift)) return -1;
      return b.lift - a.lift;
    }
    const rateA =
      a.kind === 'CRITERION'
        ? a.with_positive / a.total_positive
        : a.with_negative / a.total_negative;
    const rateB =
      b.kind === 'CRITERION'
        ? b.with_positive / b.total_positive
        : b.with_negative / b.total_negative;
    if (rateB !== rateA) return rateB - rateA;
    return a.feature_key.localeCompare(b.feature_key);
  });

  return {
    positive: totalPositive,
    negative: totalNegative,
    ready: true,
    candidates: candidates.slice(0, MAX_SUGGESTIONS_PER_BASIS),
  };
}
