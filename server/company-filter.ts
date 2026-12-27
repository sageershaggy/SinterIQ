import type { DB } from './database';
import { facetWhere, type LeadFacetInput } from './lead-filters';
import { HttpError } from './validation';
import {
  NOT_SET,
  storedCompanyFilterSchema,
  type CompanyFilter,
  type CompanyFilterCondition,
} from '../shared/company-filter';
import { UTC_TIME_ZONE, type ParsedTimeZone } from '../shared/lead-filters';
import type { Project, User } from '../shared/types';

type Param = string | number;
interface FilterContext {
  /** The account "me" means. A stored rule has none and never holds "me". */
  viewerId: number;
  nowMs?: number;
  role?: User['role'];
  tz?: ParsedTimeZone;
}

const noFacets: LeadFacetInput = {
  qualification: [],
  score: [],
  next_step: [],
  call: [],
  industry: [],
  country: [],
  city: [],
  assignee: [],
  creator: [],
  lead_status: [],
  contact_email: [],
  company_checked: [],
  confirmed_address: [],
  company_dna: [],
  channel: [],
  inactive: [],
  pushed: [],
  overdue: [],
  email_status: [],
  research: [],
  service_fit: [],
  quick: [],
  tz: UTC_TIME_ZONE,
  sort: 'updated',
};

function conditionSql(
  project: Project,
  condition: CompanyFilterCondition,
  params: Param[],
  context: FilterContext,
): string {
  if (condition.field === 'fit_score') {
    if (condition.op === 'between') {
      params.push(condition.min, condition.max);
      return 'l.score BETWEEN ? AND ?';
    }
    params.push(condition.value);
    return condition.op === 'at_least' ? 'l.score>=?' : 'l.score<=?';
  }
  // Every facet keeps the one meaning the filter bar gives it.
  const facet = (input: object) =>
    facetWhere(
      project,
      { ...noFacets, tz: context.tz ?? UTC_TIME_ZONE, ...input } as LeadFacetInput,
      params,
      context,
    ).replace(/^ AND /, '');
  if (condition.op === 'within') return facet({ added: condition.preset });
  if (condition.op === 'dates') {
    const { field, from, to } = condition;
    if (field === 'added') return facet({ added: 'CUSTOM', added_from: from, added_to: to });
    return facet({
      entered_from: from,
      entered_to: to,
      ...(field === 'pushed' ? { pushed: ['yes'] } : { lead_status: condition.stages ?? [] }),
    });
  }

  const { field, values } = condition;
  const inList = (expression: string, items: readonly Param[]) => {
    params.push(...items);
    return `${expression} IN (${items.map(() => '?').join(',')})`;
  };
  const linked = (column: string) => {
    const ids = values.filter((value) => value !== NOT_SET).map(Number);
    return [
      ...(values.includes(NOT_SET) ? [column + ' IS NULL'] : []),
      ...(ids.length ? [inList(column, ids)] : []),
    ].join(' OR ');
  };
  let sql: string;
  if (field === 'lane') sql = inList("trim(coalesce(l.lane,'')) COLLATE NOCASE", values);
  else if (field === 'campaign') sql = linked('l.campaign_id');
  else if (field === 'brand') sql = linked('l.brand_id');
  else if (field === 'came_to_us')
    sql = values
      .map((value) => `coalesce(l.came_to_us_at,'')${value === 'yes' ? '<>' : '='}''`)
      .join(' OR ');
  else sql = facet({ [field]: values });
  // A missing value is not a match, so "is not" keeps the company.
  return condition.op === 'is_not' ? `NOT coalesce((${sql}),0)` : sql;
}

/** One SQL condition over `leads l`. Values are always bound, pushed in placeholder order. */
export function companyFilterSql(
  project: Project,
  filter: CompanyFilter,
  params: Param[],
  context: FilterContext,
) {
  const groups = filter.groups.map((group) =>
    group.conditions
      .map((condition) => `(${conditionSql(project, condition, params, context)})`)
      .join(group.match === 'all' ? ' AND ' : ' OR '),
  );
  return (
    '(' +
    groups.map((group) => `(${group})`).join(filter.match === 'all' ? ' AND ' : ' OR ') +
    ')'
  );
}

/**
 * A filter saved in a rule or the daily share. One that can no longer be read matches nothing,
 * so it can never hand out more companies than the Manager chose.
 */
export function storedFilterSql(
  project: Project,
  stored: unknown,
  params: Param[],
  context: Pick<FilterContext, 'nowMs' | 'tz'>,
) {
  const parsed = storedCompanyFilterSchema.safeParse(stored);
  return parsed.success
    ? companyFilterSql(project, parsed.data, params, { ...context, viewerId: 0 })
    : '0';
}

/** Refuses campaigns of another project and brands that do not exist. */
export function assertFilterLinks(db: DB, projectId: number, filter: CompanyFilter) {
  const campaign = db.prepare('SELECT 1 FROM campaigns WHERE id=? AND project_id=?');
  const brand = db.prepare('SELECT 1 FROM brands WHERE id=?');
  for (const { conditions } of filter.groups)
    for (const condition of conditions) {
      if (condition.field !== 'campaign' && condition.field !== 'brand') continue;
      for (const value of condition.values) {
        if (value === NOT_SET) continue;
        if (condition.field === 'campaign' && !campaign.get(Number(value), projectId))
          throw new HttpError(400, 'Choose a campaign from this project.');
        if (condition.field === 'brand' && !brand.get(Number(value)))
          throw new HttpError(400, 'Choose an existing brand.');
      }
    }
}
