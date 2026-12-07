import {
  defaultUpworkFilters,
  type UpworkFilters,
  type UpworkJobMetadata,
} from '../../shared/upwork';
import { plainText, postDay, type Connector, type RawPost } from './types';

export const UPWORK_SEARCH_QUERY = `query SearchMarketplaceJobs(
  $marketPlaceJobFilter: MarketplaceJobPostingSearchFilter
  $searchType: MarketplaceJobPostingSearchType
  $sortAttributes: [MarketplaceJobPostingSearchSortAttribute!]
) {
  marketplaceJobPostingsSearch(
    marketPlaceJobFilter: $marketPlaceJobFilter
    searchType: $searchType
    sortAttributes: $sortAttributes
  ) {
    totalCount
    edges {
      node {
        id
        ciphertext
        title
        description
        createdDateTime
        publishedDateTime
        experienceLevel
        durationLabel
        totalApplicants
        amount {
          rawValue
          currency
        }
        hourlyBudgetMin {
          rawValue
          currency
        }
        hourlyBudgetMax {
          rawValue
          currency
        }
        skills {
          name
        }
        client {
          location {
            country
          }
          verificationStatus
          totalSpent {
            rawValue
          }
          totalHires
          totalFeedback
        }
      }
    }
  }
}`;

interface UpworkMoney {
  rawValue?: string | number | null;
  currency?: string | null;
}

interface UpworkNode {
  id?: string | null;
  ciphertext?: string | null;
  title?: string | null;
  description?: string | null;
  createdDateTime?: string | null;
  publishedDateTime?: string | null;
  experienceLevel?: string | null;
  durationLabel?: string | null;
  totalApplicants?: number | null;
  amount?: UpworkMoney | null;
  hourlyBudgetMin?: UpworkMoney | null;
  hourlyBudgetMax?: UpworkMoney | null;
  skills?: Array<{ name?: string | null }> | null;
  client?: {
    location?: { country?: string | null } | null;
    verificationStatus?: string | boolean | null;
    totalSpent?: UpworkMoney | null;
    totalHires?: number | null;
    totalFeedback?: number | null;
  } | null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeJobUrl(node: UpworkNode): string {
  const cipher = (node.ciphertext || '').trim();
  if (cipher) {
    const clean = cipher.startsWith('~') ? cipher : '~' + cipher;
    if (/^~[A-Za-z0-9_-]+$/.test(clean)) return 'https://www.upwork.com/jobs/' + clean;
  }
  const id = (node.id || '').trim();
  if (id && /^[A-Za-z0-9_~-]+$/.test(id))
    return 'https://www.upwork.com/jobs/' + (id.startsWith('~') ? id : '~' + id);
  return '';
}

function parsePaymentVerified(raw: string | boolean | null | undefined): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const upper = raw.trim().toUpperCase();
    if (upper === 'VERIFIED' || upper === 'TRUE') return true;
    if (upper === 'UNVERIFIED' || upper === 'FALSE' || upper === 'NOT_VERIFIED') return false;
  }
  return null;
}

function normalizeExperience(raw: string | null | undefined): string {
  const text = (raw || '').trim().toUpperCase();
  if (text.includes('EXPERT')) return 'EXPERT';
  if (text.includes('INTERMEDIATE')) return 'INTERMEDIATE';
  if (text.includes('ENTRY')) return 'ENTRY';
  return text;
}

export function buildUpworkFilterVariables(searchTerm: string, rawFilters?: Partial<UpworkFilters>) {
  const filters: UpworkFilters = { ...defaultUpworkFilters, ...rawFilters };
  const limit = Math.max(5, Math.min(25, Math.round(filters.max_results || 15)));
  const marketPlaceJobFilter: Record<string, unknown> = {
    searchExpression_eq: searchTerm.trim(),
    pagination_eq: { first: limit, after: '0' },
  };
  if (filters.job_type === 'FIXED') marketPlaceJobFilter.jobType_eq = 'FIXED';
  else if (filters.job_type === 'HOURLY') marketPlaceJobFilter.jobType_eq = 'HOURLY';
  if (filters.experience_level !== 'ANY')
    marketPlaceJobFilter.experienceLevel_eq = filters.experience_level;
  if (filters.payment_verified_only) marketPlaceJobFilter.verifiedPaymentOnly_eq = true;
  if (filters.min_budget !== null && filters.min_budget > 0)
    marketPlaceJobFilter.budgetRange_eq = { rangeStart: filters.min_budget };
  if (filters.min_hourly_rate !== null && filters.min_hourly_rate > 0)
    marketPlaceJobFilter.hourlyRate_eq = { rangeStart: filters.min_hourly_rate };

  return {
    marketPlaceJobFilter,
    searchType: 'USER_JOBS_SEARCH',
    sortAttributes: [{ field: 'RECENCY' }],
  };
}

function matchesClientFilters(meta: UpworkJobMetadata, filters: UpworkFilters): boolean {
  if (filters.job_type === 'FIXED' && meta.job_type !== 'FIXED') return false;
  if (filters.job_type === 'HOURLY' && meta.job_type !== 'HOURLY') return false;
  if (
    filters.min_budget !== null &&
    meta.job_type === 'FIXED' &&
    (meta.budget === null || meta.budget < filters.min_budget)
  )
    return false;
  if (
    filters.min_hourly_rate !== null &&
    meta.job_type === 'HOURLY' &&
    ((meta.hourly_max ?? meta.hourly_min) === null ||
      (meta.hourly_max ?? meta.hourly_min)! < filters.min_hourly_rate)
  )
    return false;
  if (filters.payment_verified_only && meta.client_payment_verified !== true) return false;
  if (
    filters.min_client_spend !== null &&
    (meta.client_total_spent === null || meta.client_total_spent < filters.min_client_spend)
  )
    return false;
  if (
    filters.experience_level !== 'ANY' &&
    meta.experience_level &&
    meta.experience_level !== filters.experience_level
  )
    return false;
  if (
    filters.max_proposals !== null &&
    meta.proposals_count !== null &&
    meta.proposals_count > filters.max_proposals
  )
    return false;
  return true;
}

function formatSummaryHeader(meta: UpworkJobMetadata): string {
  const parts: string[] = [];
  if (meta.job_type === 'FIXED' && meta.budget !== null)
    parts.push(`Fixed budget: ${meta.currency} ${meta.budget.toLocaleString('en-US')}`);
  else if (meta.job_type === 'HOURLY' && (meta.hourly_min !== null || meta.hourly_max !== null))
    parts.push(
      `Hourly rate: ${meta.currency} ${meta.hourly_min ?? '?'}–${meta.hourly_max ?? '?'}/hr`,
    );
  if (meta.experience_level) parts.push(`Level: ${meta.experience_level}`);
  if (meta.skills.length) parts.push(`Skills: ${meta.skills.join(', ')}`);
  if (meta.client_country) parts.push(`Client country: ${meta.client_country}`);
  if (meta.client_payment_verified !== null)
    parts.push(meta.client_payment_verified ? 'Payment verified' : 'Payment unverified');
  if (meta.client_total_spent !== null)
    parts.push(`Client total spend: $${Math.round(meta.client_total_spent).toLocaleString('en-US')}`);
  return parts.join(' | ');
}

export const upwork: Connector = async (query, deps) => {
  if (!deps.upworkGraphql) throw new Error('Upwork integration is not configured.');
  const { accessToken, graphql } = await deps.upworkGraphql();
  const filters: UpworkFilters = { ...defaultUpworkFilters, ...query.filters };
  const variables = buildUpworkFilterVariables(query.query, filters);
  const response = (await graphql({
    accessToken,
    query: UPWORK_SEARCH_QUERY,
    variables,
  })) as {
    data?: {
      marketplaceJobPostingsSearch?: {
        edges?: Array<{ node?: UpworkNode | null }>;
      } | null;
    } | null;
  };

  const edges = response?.data?.marketplaceJobPostingsSearch?.edges ?? [];
  const limit = Math.max(5, Math.min(25, Math.round(filters.max_results || 15)));
  const posts: RawPost[] = [];

  for (const edge of edges) {
    if (posts.length >= limit) break;
    const node = edge?.node;
    if (!node) continue;
    const url = normalizeJobUrl(node);
    const title = plainText(node.title || '');
    const description = plainText(node.description || '');
    if (!url || !title || !description) continue;

    const budget = toNumber(node.amount?.rawValue);
    const hourlyMin = toNumber(node.hourlyBudgetMin?.rawValue);
    const hourlyMax = toNumber(node.hourlyBudgetMax?.rawValue);
    const jobType: UpworkJobMetadata['job_type'] =
      hourlyMin !== null || hourlyMax !== null
        ? 'HOURLY'
        : budget !== null && budget > 0
          ? 'FIXED'
          : 'UNKNOWN';

    const meta: UpworkJobMetadata = {
      job_id: (node.ciphertext || node.id || '').trim(),
      job_type: jobType,
      budget: jobType === 'FIXED' ? budget : null,
      hourly_min: jobType === 'HOURLY' ? hourlyMin : null,
      hourly_max: jobType === 'HOURLY' ? hourlyMax : null,
      currency:
        (node.amount?.currency ||
          node.hourlyBudgetMin?.currency ||
          node.hourlyBudgetMax?.currency ||
          'USD').trim() || 'USD',
      experience_level: normalizeExperience(node.experienceLevel),
      duration: plainText(node.durationLabel || '').slice(0, 80),
      skills: (node.skills ?? [])
        .map((skill) => plainText(skill?.name || ''))
        .filter(Boolean)
        .slice(0, 12),
      proposals_count: toNumber(node.totalApplicants),
      client_country: plainText(node.client?.location?.country || '').slice(0, 80),
      client_payment_verified: parsePaymentVerified(node.client?.verificationStatus),
      client_total_spent: toNumber(node.client?.totalSpent?.rawValue),
      client_total_hires: toNumber(node.client?.totalHires),
      client_rating: toNumber(node.client?.totalFeedback),
    };

    if (!matchesClientFilters(meta, filters)) continue;

    const header = formatSummaryHeader(meta);
    posts.push({
      source: 'upwork',
      url,
      title,
      text: [header, description].filter(Boolean).join('\n\n'),
      posted_at: postDay(node.publishedDateTime || node.createdDateTime),
      company_hint: '',
      metadata: meta,
    });
  }

  return posts;
};
