import { priorEmailLeadsSql } from './first-email-guards';
import { potentialPartnerSql } from './potential-partners';
import { z } from 'zod';
import type { DB } from './database';
import { listActiveBrands } from './brand-schema';
import { brandContextForLead } from './brand-suggestion';
import { leadBrandInfo, type Brand, type BrandScoreContext } from '../shared/brands';
import { readQuickSummary } from './quick-decision';
import { getQualifyThreshold } from './check-decision';
import type { LeadIntakeSummary } from '../shared/intake';
import { retrainingChangedForLead } from './stages';
import { stageSql } from './stage-sql';
import { countSalesNew } from './sales';
import { redactContact } from './gate';
import { defaultStage, normalizeStageParam, type Stage } from '../shared/stages';
import { facetWhere, fitVerdictSql, leadFacetShape } from './lead-filters';
import { companyFilterSql } from './company-filter';
import { companyFilterParam } from '../shared/company-filter';
import { HttpError, text } from './validation';
import { storedListData } from './import';
import { fitVerdict, nextStepFor, nextStepBands, leadStatusFilters } from '../shared/types';
import type { Lead, LeadServiceFit, Project, User } from '../shared/types';

export const contactReasonSql = `CASE WHEN l.contact_status='NEEDS_AI' THEN
  (SELECT reason FROM contact_find_tasks t WHERE t.project_id=l.project_id AND t.lead_id=l.id
    ORDER BY t.id DESC LIMIT 1) END`;

export const contactedAgainSql =
  "(SELECT MAX(cs.created_at) FROM campaign_submissions cs WHERE cs.project_id=l.project_id AND cs.lead_id=l.id AND cs.outcome='DUPLICATE')";

const projectFields = `SELECT p.id,p.name,p.description,p.website,p.revision,p.trained_revision,
  p.active_version,p.rubric_json,p.created_at,p.updated_at,p.weak_site_opportunity,
  p.first_email_max_words,p.subject_max_length,p.first_email_allow_links,p.first_email_plain_text,
  p.market_countries,p.track_email_opens,p.track_email_clicks,
  p.archived_at,p.archived_by,p.brand_colour,p.show_stripe,
  p.logo IS NOT NULL AS has_logo,p.logo_updated_at AS logo_version,
  (p.id=(SELECT CAST(value AS INTEGER) FROM meta WHERE key='starter_project_id')) is_starter`;

export const projectSelect = `${projectFields},
  (SELECT COUNT(*) FROM leads WHERE project_id=p.id AND legacy_id IS NOT NULL) preserved_lead_count,
  (SELECT COUNT(*) FROM preserved_research WHERE project_id=p.id AND kind='contacts') preserved_contact_count,
  (SELECT COUNT(*) FROM preserved_research WHERE project_id=p.id AND kind<>'contacts') preserved_activity_count,
  (SELECT COUNT(*) FROM sources WHERE project_id=p.id) source_count,
  (SELECT COUNT(*) FROM project_members m JOIN accounts a ON a.id=m.account_id WHERE m.project_id=p.id AND a.removed_at IS NULL) member_count,
  (SELECT COUNT(*) FROM lead_feedback WHERE project_id=p.id AND applied_version IS NULL) pending_feedback_count,
  (SELECT COUNT(*) FROM leads WHERE project_id=p.id AND archived_at IS NULL) lead_count,
  (SELECT COUNT(*) FROM leads l WHERE project_id=p.id AND archived_at IS NULL AND ${fitVerdictSql}='QUALIFIED' AND training_version=p.active_version AND qualified_revision=revision AND p.trained_revision=p.revision) qualified_count,
  (SELECT COUNT(*) FROM leads l WHERE project_id=p.id AND archived_at IS NULL AND contact_status NOT IN ('FINDING','NEEDS_AI') AND status<>'DISQUALIFIED' AND (${fitVerdictSql} IN ('UNREVIEWED','NEEDS_REVIEW') OR training_version IS NOT p.active_version OR qualified_revision IS NOT revision OR p.trained_revision IS NOT p.revision)) review_count
  FROM projects p`;

export const serializeProject = (row: Record<string, unknown>) => {
  const { rubric_json, ...rest } = row;
  return {
    ...rest,
    first_email_allow_links: Boolean(rest.first_email_allow_links),
    first_email_plain_text: Boolean(rest.first_email_plain_text),
    market_countries: JSON.parse(String(rest.market_countries ?? '[]')),
    track_email_opens: Boolean(rest.track_email_opens),
    track_email_clicks: Boolean(rest.track_email_clicks),
    has_logo: Boolean(rest.has_logo),
    show_stripe: Boolean(rest.show_stripe),
    is_starter: Boolean(rest.is_starter),
    weak_site_opportunity: Boolean(rest.weak_site_opportunity),
    archived_at: (rest.archived_at as string | null) ?? null,
    archived_by: String(rest.archived_by ?? ''),
    rubric: JSON.parse(String(rubric_json)),
  } as unknown as Project;
};

/**
 * Administrators reach every project. A researcher reaches only assigned projects, and an
 * unassigned project is reported as missing so membership cannot be probed by ID.
 */
function readProject(db: DB, select: string, id: number, user?: User) {
  const row = db.prepare(select + ' WHERE p.id=?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row || (user && !canReach(db, user, id))) throw new HttpError(404, 'Project not found.');
  return serializeProject(row);
}

// Internal work only. Listing counts scan the entire project and must stay
// out of each bulk poll, library chunk and qualification batch.
export function projectForWork(db: DB, id: number, user?: User) {
  return readProject(db, projectFields + ' FROM projects p', id, user);
}

export function getProject(db: DB, id: number, user?: User) {
  return { ...readProject(db, projectSelect, id, user), sales_new_count: countSalesNew(db, id) };
}

export function canReach(db: DB, user: Pick<User, 'id' | 'role'>, projectId: number) {
  return (
    user.role === 'admin' ||
    Boolean(
      db
        .prepare('SELECT 1 FROM project_members WHERE project_id=? AND account_id=?')
        .get(projectId, user.id),
    )
  );
}

/** leads.service_fit as stored (server/service-fit-schema.ts); anything unreadable is none. */
function storedServiceFit(value: unknown): LeadServiceFit {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is LeadServiceFit[number] =>
            typeof item?.category === 'string' && (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
        )
      : [];
  } catch {
    return [];
  }
}

function serializeLeadBase(
  row: Lead,
  project: Project,
  activeBrands?: Brand[],
  qualifyThreshold?: number,
  brandContext?: BrandScoreContext & { service_fit?: LeadServiceFit },
  latestIntake?: LeadIntakeSummary | null,
  resultChangedAfterRetraining?: boolean,
): Lead & { stage: Stage } {
  const stale = Boolean(
    row.latest_run_id &&
    (row.training_version !== project.active_version ||
      row.qualified_revision !== row.revision ||
      project.revision !== project.trained_revision),
  );
  const stage: Stage = normalizeStageParam(row.stage ?? '') ?? defaultStage;
  const service_fit = storedServiceFit(row.service_fit);
  const brand_id = row.brand_id ?? null;
  const brand_fixed_at = row.brand_fixed_at ?? null;
  const { partner_run_id, ...fields } = row as Lead & { partner_run_id?: number };
  return {
    ...fields,
    potential_partner: Boolean(row.potential_partner),
    stage,
    reviewed: Boolean(row.reviewed),
    stale,
    result_changed_after_retraining: Boolean(resultChangedAfterRetraining),
    // A superseded result must not keep advertising an outreach step.
    next_step: stale ? 'NONE' : nextStepFor(row.status, row.score),
    sales_next_step: row.sales_next_step ?? '',
    sales_next_step_at: row.sales_next_step_at ?? null,
    service_fit,
    brand_id,
    brand_fixed_at,
    came_to_us_at: row.came_to_us_at ?? null,
    contacted_again_at: row.contacted_again_at ?? null,
    contacted_again: Boolean(row.contacted_again_at),
    ...(latestIntake !== undefined ? { latest_intake: latestIntake } : {}),
    campaign_id: row.campaign_id ?? null,
    lane: row.lane ?? null,
    channel: row.channel ?? null,
    ...(activeBrands
      ? {
          brand: leadBrandInfo(
            { brand_id, service_fit: brandContext?.service_fit ?? service_fit },
            activeBrands,
            brandContext,
          ),
        }
      : {}),
    ...(qualifyThreshold !== undefined ? { qualify_threshold: qualifyThreshold } : {}),
    list_data: storedListData(row.list_data),
    ...('has_handoff' in row
      ? { has_handoff: Boolean((row as { has_handoff?: unknown }).has_handoff) }
      : {}),
    ...('quick_raw' in row
      ? {
          quick: readQuickSummary((row as { quick_raw?: unknown }).quick_raw, row, project),
          quick_raw: undefined,
        }
      : {}),
  };
}

export function serializeLead(
  row: Lead,
  project: Project,
  activeBrands?: Brand[],
  qualifyThreshold?: number,
  brandContext?: BrandScoreContext & { service_fit?: LeadServiceFit },
  latestIntake?: LeadIntakeSummary | null,
  resultChangedAfterRetraining?: boolean,
  viewer?: Parameters<typeof redactContact>[2],
): Lead {
  const base = serializeLeadBase(
    row,
    project,
    activeBrands,
    qualifyThreshold,
    brandContext,
    latestIntake,
    resultChangedAfterRetraining,
  );
  // Keep an explicit human decision intact. Apply the current score bands
  // to older unreviewed recommendations without rewriting the stored run.
  if (!base.reviewed && !base.stale) base.status = fitVerdict(base.status, base.score);
  return redactContact(base, base.stage, viewer);
}

export const pipelineFocusValues = ['idle', 'past_close', 'no_step', 'proposals'] as const;

export const leadQuerySchema = z.object({
  library_job: z.coerce.number().int().positive().optional(),
  focus: z.enum([...pipelineFocusValues, 'first_contact']).optional(),
  search: text(200).default(''),
  q: text(200).default(''),
  status: z.enum(leadStatusFilters).default('ALL'),
  assigned_to: z.enum(['any', 'me']).default('any'),
  // The Filters panel: qualification, fit score, calls, industry, location, assignee, lead
  // status, research, service fit, date added and the sort order (server/lead-filters.ts).
  ...leadFacetShape,
  // The AND/OR groups, as JSON. They narrow whatever the filters above already allow.
  match: companyFilterParam.optional(),
  // Archived leads are hidden from every default list; 'only' lists them for restoring.
  archived: z.enum(['exclude', 'only']).default('exclude'),
});

// View as affects the displayed queues only. Project access is checked by the route.
export function companyListFilter(
  project: Project,
  input: z.infer<typeof leadQuerySchema>,
  user: User,
  nowMs: number,
  viewAs?: Pick<User, 'id' | 'role'> | null,
) {
  const viewer = viewAs ?? user;
  return leadFilter(project, input, viewer.id, true, { role: viewer.role, nowMs });
}

/**
 * One filter definition, shared by the lead list and the CSV export so both agree.
 * Columns are qualified with `l.` so callers can join the assignee and call count.
 */
export function leadFilter(
  project: Project,
  input: z.infer<typeof leadQuerySchema>,
  viewerId: number,
  searchContacts = true,
  display?: { role: User['role']; nowMs: number },
) {
  // For positive checks prefer the candidate rowids, even for the came-to-us count.
  // Unary + keeps SQLite from choosing a walk of the whole project index instead.
  const checked = input.company_checked.length === 1 && input.company_checked[0] === 'yes';
  let where = checked ? '+l.project_id=?' : 'l.project_id=?';
  const params: (string | number)[] = [project.id];
  where +=
    input.archived === 'only' ? ' AND l.archived_at IS NOT NULL' : ' AND l.archived_at IS NULL';
  if (input.library_job !== undefined) {
    where += ` AND EXISTS (SELECT 1 FROM lead_library_ledger g
      WHERE g.project_id=l.project_id AND g.lead_id=l.id AND g.job_id=?)`;
    params.push(input.library_job);
  }
  if (input.focus === 'first_contact') {
    // Set-based equivalent of isFirstEmail for counts, lists and exports.
    where += ` AND l.id NOT IN (${priorEmailLeadsSql})`;
    params.push(project.id);
  }
  const searchQuery = input.search || input.q;
  if (searchQuery) {
    where += searchContacts
      ? " AND (l.name LIKE ? ESCAPE '\\' OR l.website LIKE ? ESCAPE '\\' OR l.industry LIKE ? ESCAPE '\\' OR l.country LIKE ? ESCAPE '\\' OR l.city LIKE ? ESCAPE '\\' OR l.contact_name LIKE ? ESCAPE '\\')"
      : " AND (l.name LIKE ? ESCAPE '\\' OR l.website LIKE ? ESCAPE '\\' OR l.industry LIKE ? ESCAPE '\\' OR l.country LIKE ? ESCAPE '\\' OR l.city LIKE ? ESCAPE '\\')";
    const q = '%' + searchQuery.replace(/[\\%_]/g, '\\$&') + '%';
    params.push(...(searchContacts ? [q, q, q, q, q, q] : [q, q, q, q, q]));
  }
  const current = [project.active_version || 0, project.trained_revision || 0, project.revision];
  const stale =
    '(l.training_version IS NOT ? OR l.qualified_revision IS NOT l.revision OR ? IS NOT ?)';
  if (['UNREVIEWED','REVIEW_QUEUE'].includes(input.status) && !input.contact_email.includes('find_contact'))
    where += " AND l.contact_status NOT IN ('FINDING','NEEDS_AI')";
  if (input.status === 'RESEARCH_QUEUE') {
    where +=
      " AND (" +
      stageSql +
      ") IN ('NEW','ASSIGNED') AND (SELECT r.decision FROM reviews r JOIN qualification_runs q ON q.id=r.run_id WHERE q.project_id=l.project_id AND q.lead_id=l.id ORDER BY r.id DESC LIMIT 1)='NEEDS_REVIEW'";
    where += ' AND NOT ' + potentialPartnerSql;
  } else if (input.status === 'REVIEW_QUEUE') {
    // A lead someone disqualified by hand is off the queue: the decision it was waiting for
    // has been made, and nothing a later run says puts it back without someone asking.
    where +=
      ` AND l.status<>'DISQUALIFIED' AND (${fitVerdictSql} IN ('UNREVIEWED','NEEDS_REVIEW')` +
      ' OR l.assigned_to IS NOT NULL OR (l.latest_run_id IS NOT NULL AND ' +
      stale +
      '))';
    params.push(...current);
    where += ' AND NOT ' + potentialPartnerSql;
  } else if (input.status === 'POTENTIAL_PARTNER') {
    where += ' AND ' + potentialPartnerSql;
  } else if (input.status === 'STALE') {
    where += ' AND l.latest_run_id IS NOT NULL AND ' + stale;
    params.push(...current);
  } else if (input.status === 'NO_WEBSITE') {
    where += " AND l.website=''";
  } else if (input.status === 'NEEDS_RESEARCH') {
    // The facts a qualification actually leans on. Deliberately not "any blank field": a
    // blank contact role is normal on a good record, so that would match almost everything
    // and tell nobody anything.
    where += " AND (l.website='' OR l.industry='' OR (l.city='' AND l.country=''))";
  } else if (input.status === 'ASSIGNED') {
    where += ' AND l.assigned_to IS NOT NULL';
  } else if (input.status === 'UNASSIGNED') {
    where += ` AND l.assigned_to IS NULL AND (${stageSql}) IN ('NEW','ASSIGNED') AND NOT ${potentialPartnerSql}`;
  } else if (
    input.status === 'CALL_READY' ||
    input.status === 'SEND_EMAIL' ||
    input.status === 'REVIEW_WITH_CLIENT'
  ) {
    // Mirrors nextStepFor: outreach bands only describe results from the current training.
    const band =
      input.status === 'CALL_READY'
        ? " AND l.status='QUALIFIED' AND l.score>=" + nextStepBands.call
        : input.status === 'SEND_EMAIL'
          ? " AND l.status='QUALIFIED' AND l.score>=" +
            nextStepBands.email +
            ' AND l.score<' +
            nextStepBands.call
          : " AND (l.status='NEEDS_REVIEW' OR (l.status='QUALIFIED' AND l.score>=" +
            nextStepBands.review +
            ' AND l.score<' +
            nextStepBands.email +
            '))';
    where +=
      band +
      ' AND l.latest_run_id IS NOT NULL AND l.training_version IS ? AND l.qualified_revision IS l.revision AND ? IS ?';
    params.push(...current);
  } else if (input.status !== 'ALL') {
    where += ' AND ' + fitVerdictSql + '=?';
    params.push(input.status);
    if (input.status === 'NOT_A_TARGET' || input.status === 'DISQUALIFIED')
      where += ' AND NOT ' + potentialPartnerSql;
  }
  if (input.assigned_to === 'me') {
    where += display?.role === 'sales'
      ? ' AND EXISTS (SELECT 1 FROM sales_handoffs h WHERE h.project_id=l.project_id AND h.lead_id=l.id AND h.owner_id=?)'
      : ' AND l.assigned_to=?';
    params.push(viewerId);
  }
  where += facetWhere(project, input, params, { viewerId, ...display });
  if (input.match)
    where +=
      ' AND ' + companyFilterSql(project, input.match, params, { viewerId, tz: input.tz, ...display });
  return { where, params };
}

function getRawLead(db: DB, project: Project, id: number): Lead {
  const row = db
    .prepare(
      `SELECT l.*,${potentialPartnerSql} potential_partner,` + contactReasonSql + ' contact_reason,(' +
        stageSql +
        ') stage,(' +
        contactedAgainSql +
        ') contacted_again_at FROM leads l WHERE l.id=? AND l.project_id=?',
    )
    .get(id, project.id) as Lead | undefined;
  if (!row) throw new HttpError(404, 'Lead not found in this project.');
  return row;
}

export function getInternalLead(db: DB, project: Project, id: number): Lead {
  const raw = getRawLead(db, project, id);
  return serializeLeadBase(
    raw,
    project,
    listActiveBrands(db),
    getQualifyThreshold(db),
    brandContextForLead(db, raw),
    undefined,
    retrainingChangedForLead(db, project.id, raw),
  );
}

export function getLead(db: DB, project: Project, id: number) {
  const raw = getRawLead(db, project, id);
  return serializeLead(
    raw,
    project,
    listActiveBrands(db),
    getQualifyThreshold(db),
    brandContextForLead(db, raw),
    undefined,
    retrainingChangedForLead(db, project.id, raw),
  );
}
