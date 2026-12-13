import type { Express, NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { stageSql } from './stages';
import { HttpError, positiveId } from './validation';
import type { Project, User } from '../shared/types';
import {
  MIN_PER_SIDE,
  extractFeaturesWithLabels,
  normalizeRuleText,
  scoreBasis,
  suggestionBases,
  type RuleSuggestionBasisSummary,
  type RuleSuggestionCompany,
  type RuleSuggestionItem,
  type RuleSuggestionsResponse,
  type ScoredLead,
  type SuggestionBasis,
  type SuggestionKind,
  type SuggestionStatus,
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

export function installRuleSuggestions(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
  },
) {
  const { db, getProject } = deps;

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
