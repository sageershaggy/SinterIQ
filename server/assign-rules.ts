import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { applyAssignment, assertAssignee } from './assign';
import { openCheckCounts, pickFewestOpen } from './assign-even';
import { audit, hash, now, type DB } from './database';
import { stageSql } from './stage-sql';
import { potentialPartnerSql } from './potential-partners';
import { assertFilterLinks, storedFilterSql } from './company-filter';
import { projectForWork } from './lead-query';
import { resolveScorecardTimeZone } from './scorecard';
import { HttpError, positiveId, requiredText, text } from './validation';
import {
  assignRuleTargetTypes,
  type AssignRule,
  type AssignRuleApplyResult,
  type AssignRuleConditions,
  type AssignRuleMatch,
  type AssignRulePreview,
  type AssignRuleTargetType,
  type AssignRuleTestResult,
} from '../shared/assign-rules';
import { storedCompanyFilterSchema, storedFilterInput } from '../shared/company-filter';
import type { Project, User } from '../shared/types';

const conditionsSchema = z
  .object({
    country: text(120).optional(),
    industry: text(200).optional(),
    lane: text(40).optional(),
    channel: text(40).optional(),
    campaign_id: z.number().int().positive().optional(),
    service_fit: text(120).optional(),
    brand_id: z.number().int().positive().optional(),
    came_to_us: z.boolean().optional(),
    filter: storedFilterInput.optional(),
  })
  .strict();

const ruleInputSchema = z
  .object({
    name: requiredText(120),
    enabled: z.boolean().optional().default(true),
    conditions: conditionsSchema.default({}),
    target_type: z.enum(assignRuleTargetTypes),
    target_account_id: z.number().int().positive().nullable().optional().default(null),
    target_account_ids: z.array(z.number().int().positive()).max(50).optional().default([]),
  })
  .strict();

const reorderSchema = z
  .object({
    rule_ids: z.array(z.number().int().positive()).min(1).max(200),
  })
  .strict();

const applySchema = z
  .object({
    confirm: z.literal(true, { error: 'Confirm before applying assignment rules.' }),
    fingerprint: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

interface RawRuleRow {
  id: number;
  project_id: number;
  name: string;
  position: number;
  enabled: number;
  conditions_json: string;
  target_type: AssignRuleTargetType;
  target_account_id: number | null;
  target_account_ids_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface LeadRuleContext {
  id: number;
  name: string;
  country: string;
  industry: string;
  lane: string | null;
  channel: string | null;
  campaign_id: number | null;
  service_fit: string;
  brand_id: number | null;
  came_to_us_at: string | null;
  assigned_to: number | null;
}

interface EligibleAccount {
  id: number;
  name: string;
  role: User['role'];
}

function cleanConditions(
  raw: Omit<AssignRuleConditions, 'filter'> & { filter?: AssignRuleConditions['filter'] | null },
): AssignRuleConditions {
  const out: AssignRuleConditions = {};
  if (raw.country?.trim()) out.country = raw.country.trim();
  if (raw.industry?.trim()) out.industry = raw.industry.trim();
  if (raw.lane?.trim()) out.lane = raw.lane.trim();
  if (raw.channel?.trim()) out.channel = raw.channel.trim();
  if (raw.campaign_id !== undefined) out.campaign_id = raw.campaign_id;
  if (raw.service_fit?.trim()) out.service_fit = raw.service_fit.trim();
  if (raw.brand_id !== undefined) out.brand_id = raw.brand_id;
  if (raw.came_to_us !== undefined) out.came_to_us = raw.came_to_us;
  // An unreadable stored filter is kept: dropping it would make the rule match more companies.
  if (raw.filter) out.filter = raw.filter;
  return out;
}

function parseConditions(raw: string): AssignRuleConditions {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return cleanConditions(parsed as AssignRuleConditions);
    }
  } catch {
    // Fall back to empty conditions.
  }
  return {};
}

function parseIdList(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.filter((v): v is number => Number.isInteger(v) && v > 0))];
    }
  } catch {
    // Fall back to empty list.
  }
  return [];
}

function parseServiceCategories(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is { category: string; fit: string } =>
          Boolean(item) &&
          typeof item.category === 'string' &&
          (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
      )
      .map((item) => item.category.trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function eligibleAccountsById(db: DB, projectId: number): Map<number, EligibleAccount> {
  const rows = db
    .prepare(
      `SELECT a.id, a.name, a.role
       FROM accounts a
       WHERE a.active = 1 AND a.removed_at IS NULL AND a.role IN ('researcher','admin')
         AND (a.role = 'admin' OR EXISTS (
           SELECT 1 FROM project_members m WHERE m.project_id = ? AND m.account_id = a.id
         ))`,
    )
    .all(projectId) as EligibleAccount[];
  return new Map(rows.map((row) => [row.id, row]));
}

function allAccountNames(db: DB, ids: number[]): Map<number, string> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (unique.length === 0) return new Map();
  const rows = db
    .prepare(`SELECT id, name FROM accounts WHERE id IN (${unique.map(() => '?').join(',')})`)
    .all(...unique) as Array<{ id: number; name: string }>;
  return new Map(rows.map((row) => [row.id, row.name]));
}

export function listAssignmentRules(db: DB, projectId: number): AssignRule[] {
  const rows = db
    .prepare(
      `SELECT id, project_id, name, position, enabled, conditions_json,
              target_type, target_account_id, target_account_ids_json,
              created_by, created_at, updated_at
       FROM assignment_rules
       WHERE project_id = ?
       ORDER BY position ASC, id ASC`,
    )
    .all(projectId) as RawRuleRow[];

  const referencedIds: number[] = [];
  const parsedIds = rows.map((row) => {
    const list = parseIdList(row.target_account_ids_json);
    if (row.target_account_id !== null) referencedIds.push(row.target_account_id);
    referencedIds.push(...list);
    return list;
  });
  const names = allAccountNames(db, referencedIds);

  return rows.map((row, idx) => {
    const ids = parsedIds[idx];
    return {
      id: row.id,
      project_id: row.project_id,
      name: row.name,
      position: row.position,
      enabled: Boolean(row.enabled),
      conditions: parseConditions(row.conditions_json),
      target_type: row.target_type,
      target_account_id: row.target_account_id,
      target_account_name:
        row.target_account_id !== null ? (names.get(row.target_account_id) ?? null) : null,
      target_account_ids: ids,
      target_account_names: ids.map((id) => names.get(id) ?? `Account #${id}`),
      created_by: row.created_by,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });
}

function matchesConditions(lead: LeadRuleContext, cond: AssignRuleConditions): boolean {
  if (cond.country !== undefined) {
    if (lead.country.trim().toLowerCase() !== cond.country.trim().toLowerCase()) return false;
  }
  if (cond.industry !== undefined) {
    const leadIndustry = lead.industry.trim().toLowerCase();
    const want = cond.industry.trim().toLowerCase();
    if (!leadIndustry || !leadIndustry.includes(want)) return false;
  }
  if (cond.lane !== undefined) {
    if ((lead.lane ?? '').trim().toLowerCase() !== cond.lane.trim().toLowerCase()) return false;
  }
  if (cond.channel !== undefined) {
    if ((lead.channel ?? '').trim().toLowerCase() !== cond.channel.trim().toLowerCase()) return false;
  }
  if (cond.campaign_id !== undefined) {
    if (lead.campaign_id !== cond.campaign_id) return false;
  }
  if (cond.service_fit !== undefined) {
    const categories = parseServiceCategories(lead.service_fit);
    if (!categories.includes(cond.service_fit.trim().toLowerCase())) return false;
  }
  if (cond.brand_id !== undefined) {
    if (lead.brand_id !== cond.brand_id) return false;
  }
  if (cond.came_to_us !== undefined) {
    const isInbound = Boolean(lead.came_to_us_at);
    if (isInbound !== cond.came_to_us) return false;
  }
  return true;
}

type FilterMatches = ReadonlyMap<number, ReadonlySet<number>>;

/** Checked once per loaded rule, not once per company. */
const readable = new WeakMap<object, boolean>();
function filterReadable(filter: unknown) {
  if (typeof filter !== 'object' || !filter) return false;
  let ok = readable.get(filter);
  if (ok === undefined)
    readable.set(filter, (ok = storedCompanyFilterSchema.safeParse(filter).success));
  return ok;
}

/** Which of these companies each enabled rule's AND/OR filter keeps, asked of the database once. */
function filterMatches(
  db: DB,
  projectId: number,
  rules: readonly AssignRule[],
  leads: readonly LeadRuleContext[],
): FilterMatches {
  const matches = new Map<number, Set<number>>();
  const filtered = rules.filter((rule) => rule.enabled && rule.conditions.filter);
  if (!filtered.length || !leads.length) return matches;
  const project = projectForWork(db, projectId);
  const context = { nowMs: Date.now(), tz: resolveScorecardTimeZone(db, undefined) };
  const ids = JSON.stringify(leads.map((lead) => lead.id));
  for (const rule of filtered) {
    const params: (string | number)[] = [projectId, ids];
    const sql = storedFilterSql(project, rule.conditions.filter, params, context);
    const kept = db
      .prepare(
        `SELECT l.id FROM leads l
         WHERE l.project_id=? AND l.id IN (SELECT value FROM json_each(?)) AND ${sql}`,
      )
      .pluck()
      .all(...params) as number[];
    matches.set(rule.id, new Set(kept));
  }
  return matches;
}

function evaluateLeadAgainstRules(
  lead: LeadRuleContext,
  rules: readonly AssignRule[],
  filters: FilterMatches,
  eligible: ReadonlyMap<number, EligibleAccount>,
  loads: Map<number, number>,
  incrementLoad: boolean,
): {
  match: AssignRuleMatch | null;
  skipped: Array<{ rule_id: number; rule_name: string; reason: string }>;
} {
  const skipped: Array<{ rule_id: number; rule_name: string; reason: string }> = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!matchesConditions(lead, rule.conditions)) continue;
    if (rule.conditions.filter && !filters.get(rule.id)?.has(lead.id)) {
      skipped.push({
        rule_id: rule.id,
        rule_name: rule.name,
        reason: filterReadable(rule.conditions.filter)
          ? 'The company does not match this rule’s filter.'
          : 'This rule’s filter can no longer be read. Edit the rule and set it again.',
      });
      continue;
    }

    if (rule.target_type === 'leave_unassigned') {
      return {
        match: {
          lead_id: lead.id,
          lead_name: lead.name,
          rule_id: rule.id,
          rule_name: rule.name,
          action: 'leave_unassigned',
          assignee_id: null,
          assignee_name: null,
        },
        skipped,
      };
    }

    if (rule.target_type === 'person') {
      const person =
        rule.target_account_id !== null ? eligible.get(rule.target_account_id) : undefined;
      if (!person) {
        skipped.push({
          rule_id: rule.id,
          rule_name: rule.name,
          reason: 'Chosen person is inactive or no longer has access to this project.',
        });
        continue;
      }
      if (incrementLoad) {
        loads.set(person.id, (loads.get(person.id) ?? 0) + 1);
      }
      return {
        match: {
          lead_id: lead.id,
          lead_name: lead.name,
          rule_id: rule.id,
          rule_name: rule.name,
          action: 'assign',
          assignee_id: person.id,
          assignee_name: person.name,
        },
        skipped,
      };
    }

    // fewest_open among chosen BDAs (or eligible non-sales members in the chosen set)
    const candidates = rule.target_account_ids
      .map((id) => eligible.get(id))
      .filter((acc): acc is EligibleAccount => Boolean(acc));
    const chosen = pickFewestOpen(candidates, loads);
    if (!chosen) {
      skipped.push({
        rule_id: rule.id,
        rule_name: rule.name,
        reason: 'None of the chosen people are active in this project.',
      });
      continue;
    }
    if (incrementLoad) {
      loads.set(chosen.id, (loads.get(chosen.id) ?? 0) + 1);
    }
    return {
      match: {
        lead_id: lead.id,
        lead_name: lead.name,
        rule_id: rule.id,
        rule_name: rule.name,
        action: 'assign',
        assignee_id: chosen.id,
        assignee_name: chosen.name,
      },
      skipped,
    };
  }

  return { match: null, skipped };
}

function loadLeadContexts(db: DB, projectId: number, leadIds?: number[]): LeadRuleContext[] {
  if (leadIds !== undefined) {
    const unique = [...new Set(leadIds)].sort((a, b) => a - b);
    if (unique.length === 0) return [];
    return db
      .prepare(
        `SELECT id, name, country, industry, lane, channel, campaign_id,
                service_fit, brand_id, came_to_us_at, assigned_to
         FROM leads l
         WHERE project_id = ? AND archived_at IS NULL AND NOT ${potentialPartnerSql} AND id IN (${unique.map(() => '?').join(',')})
         ORDER BY id ASC`,
      )
      .all(projectId, ...unique) as LeadRuleContext[];
  }
  return db
    .prepare(
      `SELECT l.id, l.name, l.country, l.industry, l.lane, l.channel, l.campaign_id,
              l.service_fit, l.brand_id, l.came_to_us_at, l.assigned_to
       FROM leads l
       WHERE l.project_id = ? AND l.archived_at IS NULL AND l.assigned_to IS NULL
         AND (${stageSql}) IN ('NEW', 'ASSIGNED') AND NOT ${potentialPartnerSql}
       ORDER BY CASE WHEN l.came_to_us_at IS NOT NULL THEN 0 ELSE 1 END,
                l.came_to_us_at ASC, l.id ASC`,
    )
    .all(projectId) as LeadRuleContext[];
}

function planFingerprint(
  matches: readonly AssignRuleMatch[],
  totalUnassigned: number,
  rules: readonly AssignRule[],
): string {
  const canonical = matches.map((m) => [m.lead_id, m.rule_id, m.action, m.assignee_id]);
  const filters = rules
    .filter((rule) => rule.enabled && rule.conditions.filter)
    .map((rule) => [rule.id, rule.conditions.filter]);
  return hash(JSON.stringify({ totalUnassigned, canonical, filters })).slice(0, 32);
}

/** Read-only preview of applying project assignment rules to currently unassigned companies. */
export function previewAssignmentRules(db: DB, projectId: number): AssignRulePreview {
  const rules = listAssignmentRules(db, projectId);
  const unassigned = loadLeadContexts(db, projectId);
  const filters = filterMatches(db, projectId, rules, unassigned);
  const eligible = eligibleAccountsById(db, projectId);
  const loads = new Map(openCheckCounts(db, projectId));

  const matches: AssignRuleMatch[] = [];
  let toAssign = 0;
  let leftUnassigned = 0;
  let noMatch = 0;

  for (const lead of unassigned) {
    const { match } = evaluateLeadAgainstRules(lead, rules, filters, eligible, loads, true);
    if (!match) {
      noMatch++;
      continue;
    }
    matches.push(match);
    if (match.action === 'assign') toAssign++;
    else leftUnassigned++;
  }

  return {
    total_unassigned: unassigned.length,
    matches,
    to_assign_count: toAssign,
    left_unassigned_count: leftUnassigned,
    no_match_count: noMatch,
    fingerprint: planFingerprint(matches, unassigned.length, rules),
  };
}

const RULE_SYSTEM_ACTOR: User = {
  id: 0,
  username: 'assignment-rule',
  name: 'Assignment rule',
  role: 'admin',
};

/**
 * Runs enabled assignment rules for newly created unassigned leads in `project`.
 * Must be called inside the caller's transaction. Routes every assignment through
 * `applyAssignment` so stage, notifications and audit stay identical.
 *
 * Returns `{ matchedIds, assignedByLead }` so callers (e.g. campaign form) know whether
 * a rule handled a lead (including `leave_unassigned`, which overrides default fallback).
 */
export function applyAssignmentRulesOnCreate(
  db: DB,
  project: Pick<Project, 'id' | 'name'>,
  leadIds: number[],
  deferSummary = false,
): { matchedLeadIds: Set<number>; assignedByLead: Map<number, number> } {
  const matchedLeadIds = new Set<number>();
  const assignedByLead = new Map<number, number>();
  if (leadIds.length === 0) return { matchedLeadIds, assignedByLead };

  const rules = listAssignmentRules(db, project.id);
  if (!rules.some((r) => r.enabled)) return { matchedLeadIds, assignedByLead };

  const leads = loadLeadContexts(db, project.id, leadIds).filter((l) => l.assigned_to === null);
  if (leads.length === 0) return { matchedLeadIds, assignedByLead };

  const eligible = eligibleAccountsById(db, project.id);
  const loads = new Map(openCheckCounts(db, project.id, leadIds));
  const filters = filterMatches(db, project.id, rules, leads);

  const groups = new Map<number, number[]>();
  for (const lead of leads) {
    const { match } = evaluateLeadAgainstRules(lead, rules, filters, eligible, loads, true);
    if (!match) continue;
    matchedLeadIds.add(lead.id);
    if (match.action === 'assign' && match.assignee_id !== null) {
      assignedByLead.set(lead.id, match.assignee_id);
      const list = groups.get(match.assignee_id);
      if (list) list.push(lead.id);
      else groups.set(match.assignee_id, [lead.id]);
    }
  }

  for (const [accountId, groupIds] of groups) {
    applyAssignment(db, project as Project, groupIds, accountId, RULE_SYSTEM_ACTOR, {
      requireAll: true,
      skipAudit: deferSummary,
      skipNotice: deferSummary,
    });
  }

  return { matchedLeadIds, assignedByLead };
}

function validateRuleInput(
  db: DB,
  project: Project,
  rawBody: unknown,
): {
  name: string;
  enabled: boolean;
  conditions: AssignRuleConditions;
  target_type: AssignRuleTargetType;
  target_account_id: number | null;
  target_account_ids: number[];
} {
  const input = ruleInputSchema.parse(rawBody);
  const conditions = cleanConditions(input.conditions);

  if (conditions.campaign_id !== undefined) {
    const camp = db
      .prepare('SELECT 1 FROM campaigns WHERE id=? AND project_id=?')
      .get(conditions.campaign_id, project.id);
    if (!camp) throw new HttpError(400, 'Choose a campaign from this project.');
  }
  if (conditions.brand_id !== undefined) {
    const brand = db
      .prepare('SELECT 1 FROM brands WHERE id=? AND archived_at IS NULL')
      .get(conditions.brand_id);
    if (!brand) throw new HttpError(400, 'Choose an active brand.');
  }
  if (conditions.filter) assertFilterLinks(db, project.id, conditions.filter);

  let targetAccountId: number | null = null;
  let targetAccountIds: number[] = [];

  if (input.target_type === 'person') {
    if (input.target_account_id === null) {
      throw new HttpError(400, 'Choose a person for this rule.');
    }
    assertAssignee(db, project, input.target_account_id);
    targetAccountId = input.target_account_id;
  } else if (input.target_type === 'fewest_open') {
    const uniqueIds = [...new Set(input.target_account_ids)];
    if (uniqueIds.length === 0) {
      throw new HttpError(400, 'Choose at least one BDA for this rule.');
    }
    for (const id of uniqueIds) {
      assertAssignee(db, project, id);
    }
    targetAccountIds = uniqueIds;
  }

  return {
    name: input.name,
    enabled: input.enabled,
    conditions,
    target_type: input.target_type,
    target_account_id: targetAccountId,
    target_account_ids: targetAccountIds,
  };
}

export function installAssignmentRules(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
  },
): void {
  const { db, getProject } = deps;

  app.get('/api/projects/:projectId/assignment-rules', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({ rules: listAssignmentRules(db, project.id) });
  });

  app.post('/api/projects/:projectId/assignment-rules', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const data = validateRuleInput(db, project, req.body);

    const created = db.transaction(() => {
      const nextPos =
        (
          db
            .prepare(
              'SELECT COALESCE(MAX(position), 0) AS max_pos FROM assignment_rules WHERE project_id=?',
            )
            .get(project.id) as { max_pos: number }
        ).max_pos + 1;
      const stamp = now();
      const id = Number(
        db
          .prepare(
            `INSERT INTO assignment_rules (
               project_id, name, position, enabled, conditions_json,
               target_type, target_account_id, target_account_ids_json,
               created_by, created_at, updated_at
             ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            project.id,
            data.name,
            nextPos,
            data.enabled ? 1 : 0,
            JSON.stringify(data.conditions),
            data.target_type,
            data.target_account_id,
            JSON.stringify(data.target_account_ids),
            req.user.name,
            stamp,
            stamp,
          ).lastInsertRowid,
      );
      audit(db, project.id, req.user.name, 'assignment_rule.created', data.name);
      return listAssignmentRules(db, project.id).find((r) => r.id === id)!;
    })();

    res.status(201).json(created);
  });

  app.put('/api/projects/:projectId/assignment-rules/:ruleId', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const ruleId = positiveId(req.params.ruleId);
    const existing = db
      .prepare("SELECT json_extract(conditions_json,'$.filter') AS filter FROM assignment_rules WHERE id=? AND project_id=?")
      .get(ruleId, project.id) as { filter: unknown } | undefined;
    if (!existing) throw new HttpError(404, 'Assignment rule not found in this project.');
    // A page opened before filters existed never sends one. Saving it would drop the restriction.
    if (existing.filter && !('filter' in Object(req.body?.conditions)))
      throw new HttpError(409, 'This rule has a filter this page cannot show. Refresh the page and edit it again.');

    const data = validateRuleInput(db, project, req.body);

    const updated = db.transaction(() => {
      db.prepare(
        `UPDATE assignment_rules
         SET name=?, enabled=?, conditions_json=?, target_type=?,
             target_account_id=?, target_account_ids_json=?, updated_at=?
         WHERE id=? AND project_id=?`,
      ).run(
        data.name,
        data.enabled ? 1 : 0,
        JSON.stringify(data.conditions),
        data.target_type,
        data.target_account_id,
        JSON.stringify(data.target_account_ids),
        now(),
        ruleId,
        project.id,
      );
      audit(db, project.id, req.user.name, 'assignment_rule.updated', data.name);
      return listAssignmentRules(db, project.id).find((r) => r.id === ruleId)!;
    })();

    res.json(updated);
  });

  app.delete('/api/projects/:projectId/assignment-rules/:ruleId', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const ruleId = positiveId(req.params.ruleId);

    db.transaction(() => {
      const existing = db
        .prepare('SELECT id, name FROM assignment_rules WHERE id=? AND project_id=?')
        .get(ruleId, project.id) as { id: number; name: string } | undefined;
      if (!existing) throw new HttpError(404, 'Assignment rule not found in this project.');

      db.prepare('DELETE FROM assignment_rules WHERE id=? AND project_id=?').run(ruleId, project.id);
      const remaining = db
        .prepare('SELECT id FROM assignment_rules WHERE project_id=? ORDER BY position ASC, id ASC')
        .all(project.id) as Array<{ id: number }>;
      const updatePos = db.prepare(
        'UPDATE assignment_rules SET position=? WHERE id=? AND project_id=?',
      );
      remaining.forEach((row, idx) => updatePos.run(idx + 1, row.id, project.id));
      audit(db, project.id, req.user.name, 'assignment_rule.deleted', existing.name);
    })();

    res.json({ deleted: true });
  });

  app.post('/api/projects/:projectId/assignment-rules/reorder', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { rule_ids: ruleIds } = reorderSchema.parse(req.body);

    const rules = db.transaction(() => {
      const current = db
        .prepare('SELECT id FROM assignment_rules WHERE project_id=? ORDER BY position ASC, id ASC')
        .all(project.id) as Array<{ id: number }>;
      const currentSet = new Set(current.map((r) => r.id));
      const uniqueInput = new Set(ruleIds);
      if (
        uniqueInput.size !== ruleIds.length ||
        uniqueInput.size !== currentSet.size ||
        ruleIds.some((id) => !currentSet.has(id))
      ) {
        throw new HttpError(400, 'Send every rule in this project once to reorder them.');
      }
      const stamp = now();
      const updatePos = db.prepare(
        'UPDATE assignment_rules SET position=?, updated_at=? WHERE id=? AND project_id=?',
      );
      ruleIds.forEach((id, idx) => updatePos.run(idx + 1, stamp, id, project.id));
      audit(
        db,
        project.id,
        req.user.name,
        'assignment_rule.reordered',
        `${ruleIds.length} rules reordered.`,
      );
      return listAssignmentRules(db, project.id);
    })();

    res.json({ rules });
  });

  app.get('/api/projects/:projectId/assignment-rules/test', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.query.lead_id);
    const lead = db
      .prepare(
        `SELECT id, name, country, industry, lane, channel, campaign_id,
                service_fit, brand_id, came_to_us_at, assigned_to
         FROM leads WHERE id=? AND project_id=?`,
      )
      .get(leadId, project.id) as LeadRuleContext | undefined;
    if (!lead) throw new HttpError(404, 'Company not found in this project.');

    const rules = listAssignmentRules(db, project.id);
    const eligible = eligibleAccountsById(db, project.id);
    const loads = new Map(openCheckCounts(db, project.id, [lead.id]));
    const filters = filterMatches(db, project.id, rules, [lead]);
    const { match, skipped } = evaluateLeadAgainstRules(
      lead,
      rules,
      filters,
      eligible,
      loads,
      false,
    );

    const body: AssignRuleTestResult = {
      lead_id: lead.id,
      lead_name: lead.name,
      matched: Boolean(match),
      rule_id: match?.rule_id ?? null,
      rule_name: match?.rule_name ?? null,
      action: match ? match.action : 'no_match',
      assignee_id: match?.assignee_id ?? null,
      assignee_name: match?.assignee_name ?? null,
      skipped_rules: skipped,
    };
    res.json(body);
  });

  app.get('/api/projects/:projectId/assignment-rules/preview', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(previewAssignmentRules(db, project.id));
  });

  app.post('/api/projects/:projectId/assignment-rules/apply', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = applySchema.parse(req.body);

    const result: AssignRuleApplyResult = db.transaction(() => {
      const plan = previewAssignmentRules(db, project.id);
      if (input.fingerprint && input.fingerprint !== plan.fingerprint) {
        throw new HttpError(
          409,
          'The unassigned companies or rules changed since the preview. Review the preview again before confirming.',
        );
      }

      const groups = new Map<number, number[]>();
      for (const item of plan.matches) {
        if (item.action === 'assign' && item.assignee_id !== null) {
          const list = groups.get(item.assignee_id);
          if (list) list.push(item.lead_id);
          else groups.set(item.assignee_id, [item.lead_id]);
        }
      }

      const byPerson: Array<{ account_id: number; name: string; count: number }> = [];
      for (const [accountId, groupIds] of groups) {
        const applied = applyAssignment(db, project, groupIds, accountId, req.user, {
          skipAudit: true,
          requireAll: true,
        });
        byPerson.push({ account_id: accountId, name: applied.name ?? '', count: applied.count });
      }
      byPerson.sort((a, b) => a.name.localeCompare(b.name));
      const assigned = byPerson.reduce((sum, p) => sum + p.count, 0);

      if (assigned > 0) {
        audit(
          db,
          project.id,
          req.user.name,
          'leads.assigned',
          `${assigned} lead(s) assigned by rules: ${byPerson.map((p) => `${p.name} ${p.count}`).join(', ')}.`,
        );
      }
      return {
        assigned,
        by_person: byPerson,
        left_unassigned: plan.left_unassigned_count,
      };
    })();

    res.json(result);
  });
}
