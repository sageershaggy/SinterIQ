import type { Express } from 'express';
import type { DB } from './database';
import { listActiveBrands } from './brand-schema';
import { currentQualificationContext } from './email-blocks';
import { positiveId } from './validation';
import {
  scoreBrands,
  type BrandScore,
  type BrandScoreComponents,
  type BrandScoreContext,
  type BrandSuggestionResponse,
  type BrandSuggestionResult,
  type ScoreBrandsInput,
} from '../shared/brands';
import type { Lead, LeadServiceFit, Project, Qualification, User } from '../shared/types';

export {
  scoreBrands,
  type BrandScore,
  type BrandScoreComponents,
  type BrandScoreContext,
  type BrandSuggestionResponse,
  type BrandSuggestionResult,
  type ScoreBrandsInput,
};

export type BrandSuggestionLeadRow = Pick<
  Lead,
  | 'id'
  | 'project_id'
  | 'brand_id'
  | 'brand_fixed_at'
  | 'latest_run_id'
  | 'revision'
  | 'qualified_revision'
  | 'training_version'
  | 'score'
> & {
  service_fit?: LeadServiceFit | string | null;
};

function parseStoredServiceFit(value: unknown): LeadServiceFit {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is LeadServiceFit[number] =>
            typeof item?.category === 'string' &&
            (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
        )
      : [];
  } catch {
    return [];
  }
}

function extractFromRunJson(
  resultJson: string | undefined,
  existingFit: LeadServiceFit,
): { service_fit: LeadServiceFit; best_service: string; opportunity_summary: string } {
  let result: Qualification | undefined;
  if (resultJson) {
    try {
      result = JSON.parse(resultJson) as Qualification;
    } catch {
      result = undefined;
    }
  }
  let fit = existingFit;
  if (!fit.length && Array.isArray(result?.service_fit)) {
    fit = result.service_fit
      .filter(
        (
          item,
        ): item is { category: string; fit: 'GOOD' | 'POSSIBLE'; reason: string; source_ids: string[] } =>
          typeof item?.category === 'string' &&
          (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
      )
      .map(({ category, fit: level }) => ({ category, fit: level }));
  }
  const best_service =
    fit.find((item) => item.fit === 'GOOD')?.category ||
    fit.find((item) => item.fit === 'POSSIBLE')?.category ||
    '';
  const opportunity_summary = (result?.opportunity?.summary || '').trim();
  return { service_fit: fit, best_service, opportunity_summary };
}

/**
 * True when the lead's brand can no longer change: either `leads.brand_fixed_at` is set or
 * a delivery with status SENT, SENDING or UNKNOWN exists for this lead in this project.
 */
export function isBrandFixed(
  db: DB,
  projectId: number,
  leadId: number,
  brandFixedAt?: string | null,
): boolean {
  if (brandFixedAt) return true;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM email_deliveries
         WHERE project_id=? AND lead_id=? AND status IN ('SENT','SENDING','UNKNOWN')
         LIMIT 1`,
      )
      .get(projectId, leadId),
  );
}

/**
 * Builds the scoring context for one lead from its latest qualification run.
 * Uses `currentQualificationContext` when the run is current; for superseded runs, keeps the
 * run's service fit and opportunity summary with `current: false` so strength is zeroed and the
 * out-of-date reason is appended.
 */
export function brandContextForLead(
  db: DB,
  lead: BrandSuggestionLeadRow,
): BrandScoreContext & { service_fit: LeadServiceFit } {
  const ctx = currentQualificationContext(db, lead as Lead);
  if (ctx.current) {
    return {
      service_fit: ctx.service_fit,
      best_service: ctx.best_service,
      opportunity_summary: ctx.opportunity_summary,
      score: lead.score ?? null,
      current: true,
    };
  }
  const storedFit = parseStoredServiceFit(lead.service_fit);
  if (!lead.latest_run_id) {
    return {
      service_fit: storedFit,
      best_service: '',
      opportunity_summary: '',
      score: lead.score ?? null,
      current: false,
    };
  }
  const run = db
    .prepare('SELECT result_json FROM qualification_runs WHERE id=? AND project_id=? AND lead_id=?')
    .get(lead.latest_run_id, lead.project_id, lead.id) as { result_json: string } | undefined;
  const extracted = extractFromRunJson(run?.result_json, storedFit);
  return {
    ...extracted,
    score: lead.score ?? null,
    current: false,
  };
}

/**
 * Batch-loads brand scoring contexts for a page of leads in one project (one query, no N+1).
 */
export function brandContextsForLeads(
  db: DB,
  project: Project,
  leads: readonly BrandSuggestionLeadRow[],
): Map<number, BrandScoreContext & { service_fit: LeadServiceFit }> {
  const result = new Map<number, BrandScoreContext & { service_fit: LeadServiceFit }>();
  const runIds = Array.from(
    new Set(
      leads
        .map((l) => l.latest_run_id)
        .filter((id): id is number => typeof id === 'number' && id > 0),
    ),
  );
  const runMap = new Map<number, string>();
  if (runIds.length > 0) {
    const placeholders = runIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, result_json FROM qualification_runs WHERE project_id=? AND id IN (${placeholders})`,
      )
      .all(project.id, ...runIds) as Array<{ id: number; result_json: string }>;
    for (const r of rows) runMap.set(r.id, r.result_json);
  }

  for (const lead of leads) {
    const storedFit = parseStoredServiceFit(lead.service_fit);
    if (!lead.latest_run_id) {
      result.set(lead.id, {
        service_fit: storedFit,
        best_service: '',
        opportunity_summary: '',
        score: lead.score ?? null,
        current: false,
      });
      continue;
    }
    const runJson = runMap.get(lead.latest_run_id);
    const current = Boolean(
      runJson !== undefined &&
        project.active_version &&
        project.trained_revision === project.revision &&
        lead.qualified_revision === lead.revision &&
        lead.training_version === project.active_version,
    );
    const extracted = extractFromRunJson(runJson, storedFit);
    result.set(lead.id, {
      ...extracted,
      score: lead.score ?? null,
      current,
    });
  }

  return result;
}

/** Computes the full brand suggestion payload for a lead without mutating anything. */
export function suggestBrandsForLead(
  db: DB,
  lead: BrandSuggestionLeadRow,
): BrandSuggestionResponse {
  const activeBrands = listActiveBrands(db);
  const ctx = brandContextForLead(db, lead);
  const scored = scoreBrands({
    brands: activeBrands,
    service_fit: ctx.service_fit,
    best_service: ctx.best_service ?? '',
    opportunity_summary: ctx.opportunity_summary ?? '',
    score: ctx.score ?? null,
    current: Boolean(ctx.current),
  });
  const fixed = isBrandFixed(db, lead.project_id, lead.id, lead.brand_fixed_at);
  return {
    ...scored,
    brand_id: lead.brand_id ?? null,
    fixed,
  };
}

/**
 * Resolves the effective brand id for a lead: `lead.brand_id ?? scoreBrands(...).suggested_brand_id`.
 * Read-only: never writes `leads.brand_id` or changes an already-fixed brand.
 */
export function resolveBrand(
  db: DB,
  lead: Partial<BrandSuggestionLeadRow> & { id: number; project_id: number },
): number | null {
  if (lead.brand_id != null) return lead.brand_id;
  const row =
    'latest_run_id' in lead &&
    'revision' in lead &&
    'qualified_revision' in lead &&
    'training_version' in lead
      ? (lead as BrandSuggestionLeadRow)
      : (db
          .prepare(
            `SELECT id, project_id, brand_id, brand_fixed_at, latest_run_id, revision,
                    qualified_revision, training_version, score, service_fit
             FROM leads WHERE id=? AND project_id=?`,
          )
          .get(lead.id, lead.project_id) as BrandSuggestionLeadRow | undefined);
  if (!row) return null;
  if (row.brand_id != null) return row.brand_id;
  return suggestBrandsForLead(db, row).suggested_brand_id;
}

/** Installs the read-only `GET /api/projects/:projectId/leads/:leadId/brand-suggestion` route. */
export function installBrandSuggestion(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    getLead: (db: DB, project: Project, id: number) => Lead;
  },
) {
  const { db, getProject, getLead } = deps;

  app.get('/api/projects/:projectId/leads/:leadId/brand-suggestion', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    res.json(suggestBrandsForLead(db, lead));
  });
}
