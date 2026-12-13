import type { Express, NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { computeCostMicros, getAiPriceTable } from './ai-cost';
import { stageSql } from './stages';
import { HttpError, positiveId, rubricSchema } from './validation';
import type { Project, TrainingSnapshot, User } from '../shared/types';
import {
  MIN_PER_SIDE,
  extractFeaturesWithLabels,
  normalizeRuleText,
  scoreBasis,
  suggestionBases,
  type ApproveSuggestionsResponse,
  type RuleSuggestionBasisSummary,
  type RuleSuggestionCompany,
  type RuleSuggestionItem,
  type RuleSuggestionsResponse,
  type ScoredLead,
  type SkippedRuleSuggestion,
  type SuggestionBasis,
  type SuggestionKind,
  type SuggestionStatus,
  type TrainingImpact,
  type TrainingVersionAddedRule,
} from '../shared/rule-suggestions';

interface BasisLeadRow {
  id: number;
  country: string;
  industry: string;
  employee_count: string;
  service_fit: string;
  latest_run_id: number | null;
  grp: 'P' | 'N';
}

interface StoredSuggestionRow {
  id: number;
  project_id: number;
  kind: SuggestionKind;
  basis: SuggestionBasis;
  feature_key: string;
  rule_text: string;
  with_positive: number;
  total_positive: number;
  with_negative: number;
  total_negative: number;
  lead_ids_json: string;
  status: SuggestionStatus;
  project_revision: number;
  computed_at: string;
  decided_by: string | null;
  decided_at: string | null;
  approved_revision: number | null;
  dismissed_total: number | null;
}

const editSuggestionSchema = z
  .object({
    rule_text: z
      .string()
      .refine((v) => !/[\r\n]/.test(v), 'Rule text must be a single line.')
      .transform((v) => v.trim())
      .pipe(
        z
          .string()
          .min(1, 'Enter a rule sentence.')
          .max(800, 'Rule text must be at most 800 characters.'),
      ),
  })
  .strict();

const approveBatchSchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(20),
    revision: z.number().int().positive(),
  })
  .strict();

const MAX_RUBRIC_RULES = 20;

function compositeKey(basis: SuggestionBasis, kind: SuggestionKind, featureKey: string): string {
  return `${basis}|${kind}|${featureKey}`;
}

function queryBasisLeads(db: DB, projectId: number, basis: SuggestionBasis): BasisLeadRow[] {
  if (basis === 'WON_VS_LOST') {
    return db
      .prepare(
        `SELECT l.id, l.country, l.industry, l.employee_count, l.service_fit, l.latest_run_id,
                CASE WHEN (${stageSql}) = 'WON' THEN 'P' ELSE 'N' END AS grp
         FROM leads l
         WHERE l.project_id = ? AND (${stageSql}) IN ('WON', 'LOST')
         ORDER BY l.id ASC`,
      )
      .all(projectId) as BasisLeadRow[];
  }
  return db
    .prepare(
      `SELECT l.id, l.country, l.industry, l.employee_count, l.service_fit, l.latest_run_id,
              CASE WHEN (${stageSql}) = 'NOT_A_FIT' THEN 'N' ELSE 'P' END AS grp
       FROM leads l
       WHERE l.project_id = ?
         AND ((${stageSql}) = 'NOT_A_FIT'
              OR EXISTS (SELECT 1 FROM lead_status_events s
                         WHERE s.project_id = l.project_id AND s.lead_id = l.id AND s.to_status = 'REPLIED'))
       ORDER BY l.id ASC`,
    )
    .all(projectId) as BasisLeadRow[];
}

function countBasisGroups(db: DB, projectId: number, basis: SuggestionBasis): RuleSuggestionBasisSummary {
  const rows =
    basis === 'WON_VS_LOST'
      ? (db
          .prepare(
            `SELECT CASE WHEN (${stageSql}) = 'WON' THEN 'P' ELSE 'N' END AS grp, COUNT(*) AS n
             FROM leads l
             WHERE l.project_id = ? AND (${stageSql}) IN ('WON', 'LOST')
             GROUP BY grp`,
          )
          .all(projectId) as Array<{ grp: 'P' | 'N'; n: number }>)
      : (db
          .prepare(
            `SELECT CASE WHEN (${stageSql}) = 'NOT_A_FIT' THEN 'N' ELSE 'P' END AS grp, COUNT(*) AS n
             FROM leads l
             WHERE l.project_id = ?
               AND ((${stageSql}) = 'NOT_A_FIT'
                    OR EXISTS (SELECT 1 FROM lead_status_events s
                               WHERE s.project_id = l.project_id AND s.lead_id = l.id AND s.to_status = 'REPLIED'))
             GROUP BY grp`,
          )
          .all(projectId) as Array<{ grp: 'P' | 'N'; n: number }>);

  let positive = 0;
  let negative = 0;
  for (const row of rows) {
    if (row.grp === 'P') positive = row.n;
    else negative = row.n;
  }
  return {
    basis,
    positive,
    negative,
    ready: positive >= MIN_PER_SIDE && negative >= MIN_PER_SIDE,
    need_per_side: MIN_PER_SIDE,
  };
}

function readSiteHealthByRun(db: DB, projectId: number, runIds: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  const unique = [...new Set(runIds.filter((id) => Number.isInteger(id) && id > 0))];
  const chunkSize = 400;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, evidence_json FROM qualification_runs WHERE project_id = ? AND id IN (${placeholders})`,
      )
      .all(projectId, ...chunk) as Array<{ id: number; evidence_json: string }>;
    for (const row of rows) {
      try {
        const evidence = JSON.parse(row.evidence_json) as Array<{
          kind?: unknown;
          content?: unknown;
        }>;
        if (!Array.isArray(evidence)) continue;
        const lines = evidence
          .filter(
            (item): item is { kind: 'site_health'; content: string } =>
              Boolean(item) && item.kind === 'site_health' && typeof item.content === 'string',
          )
          .flatMap((item) =>
            item.content
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean),
          );
        if (lines.length > 0) map.set(row.id, lines);
      } catch {
        // Malformed evidence JSON produces no health features.
      }
    }
  }
  return map;
}

function parseLeadIds(raw: string): { positive: number[]; negative: number[] } {
  try {
    const parsed = JSON.parse(raw) as { positive?: unknown; negative?: unknown };
    const clean = (arr: unknown): number[] =>
      Array.isArray(arr)
        ? arr.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
        : [];
    return { positive: clean(parsed?.positive), negative: clean(parsed?.negative) };
  } catch {
    return { positive: [], negative: [] };
  }
}

function resolveLeadNames(db: DB, projectId: number, ids: number[]): Map<number, string> {
  const names = new Map<number, string>();
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const chunkSize = 400;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id, name FROM leads WHERE project_id = ? AND id IN (${placeholders})`)
      .all(projectId, ...chunk) as Array<{ id: number; name: string }>;
    for (const row of rows) names.set(row.id, row.name);
  }
  return names;
}

function hydrateSuggestions(
  db: DB,
  projectId: number,
  rows: StoredSuggestionRow[],
): RuleSuggestionItem[] {
  const parsedIds = rows.map((row) => parseLeadIds(row.lead_ids_json));
  const allIds = parsedIds.flatMap((entry) => [...entry.positive, ...entry.negative]);
  const names = resolveLeadNames(db, projectId, allIds);

  const toCompanies = (ids: number[]): RuleSuggestionCompany[] => {
    const list: RuleSuggestionCompany[] = [];
    for (const id of ids) {
      const name = names.get(id);
      if (name !== undefined) list.push({ id, name });
    }
    return list;
  };

  return rows.map((row, idx) => ({
    id: row.id,
    kind: row.kind,
    basis: row.basis,
    feature_key: row.feature_key,
    rule_text: row.rule_text,
    with_positive: row.with_positive,
    total_positive: row.total_positive,
    with_negative: row.with_negative,
    total_negative: row.total_negative,
    companies: {
      positive: toCompanies(parsedIds[idx].positive),
      negative: toCompanies(parsedIds[idx].negative),
    },
    status: row.status,
  }));
}

export function listSuggestions(db: DB, project: Project): RuleSuggestionsResponse {
  const bases = suggestionBases.map((basis) => countBasisGroups(db, project.id, basis));
  const rows = db
    .prepare(
      `SELECT * FROM rule_suggestions
       WHERE project_id = ? AND status = 'PENDING'
       ORDER BY CASE basis WHEN 'WON_VS_LOST' THEN 0 ELSE 1 END,
                (with_positive + with_negative) DESC,
                id ASC`,
    )
    .all(project.id) as StoredSuggestionRow[];
  return {
    bases,
    items: hydrateSuggestions(db, project.id, rows),
  };
}

export function refreshSuggestions(
  db: DB,
  project: Project,
  actor?: string,
): { created: number; updated: number; staled: number; pending: number } {
  return db.transaction(() => {
    const rubricTexts = new Set<string>(
      [...(project.rubric.criteria || []), ...(project.rubric.exclusions || [])].map(
        normalizeRuleText,
      ),
    );

    const approvedKeys = new Set<string>(
      (
        db
          .prepare(
            "SELECT DISTINCT feature_key FROM rule_suggestions WHERE project_id = ? AND status = 'APPROVED'",
          )
          .all(project.id) as Array<{ feature_key: string }>
      ).map((r) => r.feature_key),
    );

    const existingPendingRows = db
      .prepare(
        "SELECT id, basis, kind, feature_key, rule_text FROM rule_suggestions WHERE project_id = ? AND status = 'PENDING'",
      )
      .all(project.id) as Array<{
      id: number;
      basis: SuggestionBasis;
      kind: SuggestionKind;
      feature_key: string;
      rule_text: string;
    }>;
    const pendingByKey = new Map(
      existingPendingRows.map((row) => [compositeKey(row.basis, row.kind, row.feature_key), row]),
    );

    const dismissedRows = db
      .prepare(
        `SELECT basis, kind, feature_key, dismissed_total, total_positive, total_negative
         FROM rule_suggestions
         WHERE project_id = ? AND status = 'DISMISSED'
         ORDER BY id ASC`,
      )
      .all(project.id) as Array<{
      basis: SuggestionBasis;
      kind: SuggestionKind;
      feature_key: string;
      dismissed_total: number | null;
      total_positive: number;
      total_negative: number;
    }>;
    const latestDismissedTotal = new Map<string, number>();
    for (const row of dismissedRows) {
      const total = row.dismissed_total ?? row.total_positive + row.total_negative;
      latestDismissedTotal.set(compositeKey(row.basis, row.kind, row.feature_key), total);
    }

    const basisLeads = new Map<SuggestionBasis, BasisLeadRow[]>();
    const runIds: number[] = [];
    for (const basis of suggestionBases) {
      const rows = queryBasisLeads(db, project.id, basis);
      basisLeads.set(basis, rows);
      if (project.weak_site_opportunity) {
        for (const row of rows) {
          if (row.latest_run_id !== null) runIds.push(row.latest_run_id);
        }
      }
    }

    const healthByRun =
      project.weak_site_opportunity && runIds.length > 0
        ? readSiteHealthByRun(db, project.id, runIds)
        : new Map<number, string[]>();

    const timestamp = now();
    const seenPendingIds = new Set<number>();
    let created = 0;
    let updated = 0;

    const updatePendingStmt = db.prepare(
      `UPDATE rule_suggestions
       SET with_positive = ?, total_positive = ?, with_negative = ?, total_negative = ?,
           lead_ids_json = ?, project_revision = ?, computed_at = ?
       WHERE project_id = ? AND id = ? AND status = 'PENDING'`,
    );
    const insertPendingStmt = db.prepare(
      `INSERT INTO rule_suggestions
        (project_id, kind, basis, feature_key, rule_text,
         with_positive, total_positive, with_negative, total_negative,
         lead_ids_json, status, project_revision, computed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
    );

    for (const basis of suggestionBases) {
      const rows = basisLeads.get(basis) ?? [];
      const scoredLeads: ScoredLead[] = rows.map((row) => {
        const healthLines =
          project.weak_site_opportunity && row.latest_run_id !== null
            ? (healthByRun.get(row.latest_run_id) ?? [])
            : [];
        const { features, labels } = extractFeaturesWithLabels(row, healthLines);
        return { id: row.id, grp: row.grp, features, labels };
      });

      const scored = scoreBasis(scoredLeads, {
        shouldSkip: (candidate) => {
          if (approvedKeys.has(candidate.feature_key)) return true;
          if (rubricTexts.has(normalizeRuleText(candidate.rule_text))) return true;

          const key = compositeKey(basis, candidate.kind, candidate.feature_key);
          const existing = pendingByKey.get(key);
          if (existing) {
            if (rubricTexts.has(normalizeRuleText(existing.rule_text))) return true;
            return false;
          }

          const dismissedTotal = latestDismissedTotal.get(key);
          if (dismissedTotal !== undefined) {
            const currentTotal = candidate.total_positive + candidate.total_negative;
            // Reopen only if total_positive + total_negative grew by at least 50% since dismissed_total.
            if (currentTotal * 2 < dismissedTotal * 3) return true;
          }
          return false;
        },
      });

      for (const candidate of scored.candidates) {
        const leadIdsJson = JSON.stringify({
          positive: candidate.positive_ids,
          negative: candidate.negative_ids,
        });
        const key = compositeKey(basis, candidate.kind, candidate.feature_key);
        const existing = pendingByKey.get(key);
        if (existing) {
          updatePendingStmt.run(
            candidate.with_positive,
            candidate.total_positive,
            candidate.with_negative,
            candidate.total_negative,
            leadIdsJson,
            project.revision,
            timestamp,
            project.id,
            existing.id,
          );
          seenPendingIds.add(existing.id);
          updated += 1;
        } else {
          insertPendingStmt.run(
            project.id,
            candidate.kind,
            basis,
            candidate.feature_key,
            candidate.rule_text,
            candidate.with_positive,
            candidate.total_positive,
            candidate.with_negative,
            candidate.total_negative,
            leadIdsJson,
            project.revision,
            timestamp,
          );
          created += 1;
        }
      }
    }

    let staled = 0;
    const markStaleStmt = db.prepare(
      "UPDATE rule_suggestions SET status = 'STALE' WHERE project_id = ? AND id = ? AND status = 'PENDING'",
    );
    for (const row of existingPendingRows) {
      if (!seenPendingIds.has(row.id)) {
        markStaleStmt.run(project.id, row.id);
        staled += 1;
      }
    }

    const pending = created + updated;
    if (actor) {
      audit(
        db,
        project.id,
        actor,
        'training.suggestions_refreshed',
        `Refreshed rule suggestions: ${created} new, ${updated} updated, ${staled} stale, ${pending} pending.`,
      );
    }

    return { created, updated, staled, pending };
  })();
}

export function recordVersionRules(
  db: DB,
  projectId: number,
  version: number,
  projectRevision: number,
): number {
  const result = db
    .prepare(
      `INSERT INTO training_version_rules (project_id, version, suggestion_id, kind, rule_text)
       SELECT rs.project_id, ?, rs.id, rs.kind, rs.rule_text
       FROM rule_suggestions rs
       WHERE rs.project_id = ?
         AND rs.status = 'APPROVED'
         AND rs.approved_revision IS NOT NULL
         AND rs.approved_revision <= ?
         AND NOT EXISTS (
           SELECT 1 FROM training_version_rules tvr
           WHERE tvr.project_id = rs.project_id AND tvr.suggestion_id = rs.id
         )
       ORDER BY rs.id ASC`,
    )
    .run(version, projectId, projectRevision);
  return result.changes;
}

export function versionRulesByVersion(
  db: DB,
  projectId: number,
): Map<number, TrainingVersionAddedRule[]> {
  const rows = db
    .prepare(
      `SELECT version, suggestion_id, kind, rule_text
       FROM training_version_rules
       WHERE project_id = ?
       ORDER BY version DESC, suggestion_id ASC`,
    )
    .all(projectId) as Array<{
    version: number;
    suggestion_id: number;
    kind: SuggestionKind;
    rule_text: string;
  }>;
  const map = new Map<number, TrainingVersionAddedRule[]>();
  for (const row of rows) {
    let list = map.get(row.version);
    if (!list) {
      list = [];
      map.set(row.version, list);
    }
    list.push({
      suggestion_id: row.suggestion_id,
      kind: row.kind,
      rule_text: row.rule_text,
    });
  }
  return map;
}

export function versionRulesForVersion(
  db: DB,
  projectId: number,
  version: number,
): TrainingVersionAddedRule[] {
  return db
    .prepare(
      `SELECT suggestion_id, kind, rule_text
       FROM training_version_rules
       WHERE project_id = ? AND version = ?
       ORDER BY suggestion_id ASC`,
    )
    .all(projectId, version) as TrainingVersionAddedRule[];
}

export function computeTrainingImpact(
  db: DB,
  project: Project,
  configuredModel: string,
): TrainingImpact {
  const activeVersion = project.active_version ?? 0;
  const counts = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN l.training_version IS ? AND l.qualified_revision IS l.revision THEN 1 ELSE 0 END), 0) AS will_become_out_of_date,
         COALESCE(SUM(CASE WHEN NOT (l.training_version IS ? AND l.qualified_revision IS l.revision) THEN 1 ELSE 0 END), 0) AS already_out_of_date,
         COALESCE(SUM(CASE WHEN (${stageSql}) IN ('CONTACTED','REPLIED','AUDIT_SENT','CALL_BOOKED','PROPOSAL','WON','LATER') THEN 1 ELSE 0 END), 0) AS past_qualified
       FROM leads l
       WHERE l.project_id = ?
         AND l.archived_at IS NULL
         AND l.status <> 'DISQUALIFIED'
         AND l.latest_run_id IS NOT NULL`,
    )
    .get(activeVersion, activeVersion, project.id) as {
    will_become_out_of_date: number;
    already_out_of_date: number;
    past_qualified: number;
  };

  let beforeCriteria: string[] = [];
  let beforeExclusions: string[] = [];
  if (project.active_version) {
    const versionRow = db
      .prepare('SELECT snapshot_json FROM training_versions WHERE project_id = ? AND version = ?')
      .get(project.id, project.active_version) as { snapshot_json: string } | undefined;
    if (versionRow) {
      try {
        const snapshot = JSON.parse(versionRow.snapshot_json) as Partial<TrainingSnapshot>;
        if (Array.isArray(snapshot?.rubric?.criteria)) beforeCriteria = snapshot.rubric.criteria;
        if (Array.isArray(snapshot?.rubric?.exclusions)) {
          beforeExclusions = snapshot.rubric.exclusions;
        }
      } catch {
        // Malformed snapshot leaves before counts at 0.
      }
    }
  }

  const beforeCriteriaSet = new Set(beforeCriteria.map(normalizeRuleText));
  const beforeExclusionsSet = new Set(beforeExclusions.map(normalizeRuleText));
  const afterCriteria = project.rubric.criteria ?? [];
  const afterExclusions = project.rubric.exclusions ?? [];

  const addedCriteria = afterCriteria.filter(
    (c) => !beforeCriteriaSet.has(normalizeRuleText(c)),
  ).length;
  const addedExclusions = afterExclusions.filter(
    (e) => !beforeExclusionsSet.has(normalizeRuleText(e)),
  ).length;

  const runs = counts.will_become_out_of_date + counts.already_out_of_date;
  const sampleRuns = db
    .prepare(
      `SELECT input_tokens, output_tokens, model
       FROM qualification_runs
       WHERE project_id = ?
         AND input_tokens IS NOT NULL
         AND output_tokens IS NOT NULL
       ORDER BY id DESC
       LIMIT 50`,
    )
    .all(project.id) as Array<{ input_tokens: number; output_tokens: number; model: string }>;

  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let costUsd: number | null = null;

  if (sampleRuns.length > 0) {
    const sumIn = sampleRuns.reduce((acc, row) => acc + row.input_tokens, 0);
    const sumOut = sampleRuns.reduce((acc, row) => acc + row.output_tokens, 0);
    inputTokens = Math.round((runs * sumIn) / sampleRuns.length);
    outputTokens = Math.round((runs * sumOut) / sampleRuns.length);

    const prices = getAiPriceTable(db);
    const modelForPrice =
      configuredModel && prices[configuredModel]
        ? configuredModel
        : sampleRuns.find((r) => r.model && prices[r.model])?.model ?? configuredModel;
    const micros = computeCostMicros(inputTokens, outputTokens, modelForPrice, prices);
    if (micros !== null) {
      costUsd = Number((micros / 1_000_000).toFixed(6));
    }
  }

  return {
    will_become_out_of_date: counts.will_become_out_of_date,
    already_out_of_date: counts.already_out_of_date,
    past_qualified: counts.past_qualified,
    rules_added: {
      criteria: addedCriteria,
      exclusions: addedExclusions,
    },
    criteria_before: beforeCriteria.length,
    criteria_after: afterCriteria.length,
    estimate: {
      runs,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cost_usd: costUsd,
    },
  };
}

export function installRuleSuggestions(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user?: User) => Project;
    getAiModel: () => string;
  },
) {
  const { db, getProject, getAiModel } = deps;

  const refreshLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Suggestion refresh limit reached. Please retry in 15 minutes.' },
  });

  // Check project visibility first (so an unassigned researcher gets 404, not 403), then require admin.
  const requireProjectAdmin = (req: Request, res: Response, next: NextFunction) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.user.role !== 'admin') {
      throw new HttpError(403, 'Administrator access is required.');
    }
    res.locals.suggestionProject = project;
    next();
  };

  app.get('/api/projects/:projectId/training/suggestions', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(listSuggestions(db, project));
  });

  app.get('/api/projects/:projectId/training/impact', requireProjectAdmin, (_req, res) => {
    const project = res.locals.suggestionProject as Project;
    res.json(computeTrainingImpact(db, project, getAiModel()));
  });

  app.post(
    '/api/projects/:projectId/training/suggestions/approve',
    requireProjectAdmin,
    (req, res) => {
      const scoped = res.locals.suggestionProject as Project;
      const input = approveBatchSchema.parse(req.body);
      const uniqueIds = [...new Set(input.ids)];

      const result: ApproveSuggestionsResponse = db.transaction(() => {
        const current = getProject(db, scoped.id);
        if (current.revision !== input.revision) {
          throw new HttpError(
            409,
            'This record changed in another session. Refresh before saving.',
          );
        }

        const placeholders = uniqueIds.map(() => '?').join(',');
        const loaded = db
          .prepare(
            `SELECT * FROM rule_suggestions
             WHERE project_id = ? AND status = 'PENDING' AND id IN (${placeholders})`,
          )
          .all(current.id, ...uniqueIds) as StoredSuggestionRow[];
        if (loaded.length !== uniqueIds.length) {
          throw new HttpError(
            404,
            'One or more rule suggestions were not found or are no longer pending.',
          );
        }

        const byId = new Map(loaded.map((row) => [row.id, row]));
        const ordered = uniqueIds.map((id) => byId.get(id)!);

        const criteria = [...(current.rubric.criteria ?? [])];
        const exclusions = [...(current.rubric.exclusions ?? [])];
        const seenCriteria = new Set(criteria.map(normalizeRuleText));
        const seenExclusions = new Set(exclusions.map(normalizeRuleText));

        const added: StoredSuggestionRow[] = [];
        const skipped: SkippedRuleSuggestion[] = [];
        let addedCriteria = 0;
        let addedExclusions = 0;

        for (const row of ordered) {
          const text = row.rule_text.trim();
          const norm = normalizeRuleText(text);
          if (row.kind === 'CRITERION') {
            if (seenCriteria.has(norm)) {
              skipped.push({
                id: row.id,
                kind: row.kind,
                rule_text: row.rule_text,
                reason: 'Already in the rubric.',
              });
            } else {
              seenCriteria.add(norm);
              criteria.push(text);
              added.push(row);
              addedCriteria += 1;
            }
          } else {
            if (seenExclusions.has(norm)) {
              skipped.push({
                id: row.id,
                kind: row.kind,
                rule_text: row.rule_text,
                reason: 'Already in the rubric.',
              });
            } else {
              seenExclusions.add(norm);
              exclusions.push(text);
              added.push(row);
              addedExclusions += 1;
            }
          }
        }

        if (criteria.length > MAX_RUBRIC_RULES) {
          const over = criteria.length - MAX_RUBRIC_RULES;
          throw new HttpError(
            409,
            `The rubric can hold ${MAX_RUBRIC_RULES} criteria. Remove ${over} before approving these.`,
          );
        }
        if (exclusions.length > MAX_RUBRIC_RULES) {
          const over = exclusions.length - MAX_RUBRIC_RULES;
          throw new HttpError(
            409,
            `The rubric can hold ${MAX_RUBRIC_RULES} exclusions. Remove ${over} before approving these.`,
          );
        }

        const ts = now();
        const markStale = db.prepare(
          "UPDATE rule_suggestions SET status = 'STALE' WHERE project_id = ? AND id = ? AND status = 'PENDING'",
        );

        if (added.length === 0) {
          for (const item of skipped) markStale.run(current.id, item.id);
          return {
            project: current,
            approved: 0,
            skipped,
          };
        }

        const nextRubric = rubricSchema.parse({
          ...current.rubric,
          criteria,
          exclusions,
        });

        db.prepare(
          'UPDATE projects SET rubric_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?',
        ).run(JSON.stringify(nextRubric), ts, current.id);

        const newRevision = current.revision + 1;
        const markApproved = db.prepare(
          `UPDATE rule_suggestions
           SET status = 'APPROVED', decided_by = ?, decided_at = ?, approved_revision = ?
           WHERE project_id = ? AND id = ? AND status = 'PENDING'`,
        );
        for (const row of added) {
          markApproved.run(req.user.name, ts, newRevision, current.id, row.id);
        }
        for (const item of skipped) {
          markStale.run(current.id, item.id);
        }

        const parts: string[] = [];
        if (addedCriteria > 0) {
          parts.push(`${addedCriteria} ${addedCriteria === 1 ? 'criterion' : 'criteria'}`);
        }
        if (addedExclusions > 0) {
          parts.push(`${addedExclusions} ${addedExclusions === 1 ? 'exclusion' : 'exclusions'}`);
        }
        const detail = `${added.length} ${added.length === 1 ? 'rule' : 'rules'} (${parts.join(', ')})`;
        audit(db, current.id, req.user.name, 'training.suggestions_approved', detail);

        return {
          project: getProject(db, current.id),
          approved: added.length,
          skipped,
        };
      })();

      res.json(result);
    },
  );

  app.post(
    '/api/projects/:projectId/training/suggestions/refresh',
    requireProjectAdmin,
    refreshLimit,
    (req, res) => {
      const project = res.locals.suggestionProject as Project;
      refreshSuggestions(db, project, req.user.name);
      res.json(listSuggestions(db, project));
    },
  );

  app.put('/api/projects/:projectId/training/suggestions/:id', requireProjectAdmin, (req, res) => {
    const project = res.locals.suggestionProject as Project;
    const suggestionId = positiveId(req.params.id);
    const input = editSuggestionSchema.parse(req.body);

    const updated = db.transaction(() => {
      const existing = db
        .prepare('SELECT * FROM rule_suggestions WHERE project_id = ? AND id = ?')
        .get(project.id, suggestionId) as StoredSuggestionRow | undefined;
      if (!existing) throw new HttpError(404, 'Rule suggestion not found.');
      if (existing.status !== 'PENDING') {
        throw new HttpError(409, 'Only pending rule suggestions can be edited.');
      }
      db.prepare(
        "UPDATE rule_suggestions SET rule_text = ? WHERE project_id = ? AND id = ? AND status = 'PENDING'",
      ).run(input.rule_text, project.id, suggestionId);
      return db
        .prepare('SELECT * FROM rule_suggestions WHERE project_id = ? AND id = ?')
        .get(project.id, suggestionId) as StoredSuggestionRow;
    })();

    res.json(hydrateSuggestions(db, project.id, [updated])[0]);
  });

  app.post(
    '/api/projects/:projectId/training/suggestions/:id/dismiss',
    requireProjectAdmin,
    (req, res) => {
      const project = res.locals.suggestionProject as Project;
      const suggestionId = positiveId(req.params.id);

      const dismissed = db.transaction(() => {
        const existing = db
          .prepare('SELECT * FROM rule_suggestions WHERE project_id = ? AND id = ?')
          .get(project.id, suggestionId) as StoredSuggestionRow | undefined;
        if (!existing) throw new HttpError(404, 'Rule suggestion not found.');
        if (existing.status !== 'PENDING') {
          throw new HttpError(409, 'Only pending rule suggestions can be dismissed.');
        }
        const total = existing.total_positive + existing.total_negative;
        db.prepare(
          `UPDATE rule_suggestions
           SET status = 'DISMISSED', decided_by = ?, decided_at = ?, dismissed_total = ?
           WHERE project_id = ? AND id = ? AND status = 'PENDING'`,
        ).run(req.user.name, now(), total, project.id, suggestionId);
        audit(
          db,
          project.id,
          req.user.name,
          'training.suggestion_dismissed',
          `${existing.kind} suggestion (${existing.basis}, ${existing.feature_key}) dismissed at ${existing.with_positive}/${existing.total_positive} vs ${existing.with_negative}/${existing.total_negative}.`,
        );
        return db
          .prepare('SELECT * FROM rule_suggestions WHERE project_id = ? AND id = ?')
          .get(project.id, suggestionId) as StoredSuggestionRow;
      })();

      res.json(hydrateSuggestions(db, project.id, [dismissed])[0]);
    },
  );
}
