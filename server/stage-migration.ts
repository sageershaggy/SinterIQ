import type Database from 'better-sqlite3';
import { now, type DB } from './database';
import { applyBrandAdoption, BRAND_ADOPTION_META_KEY } from './brand-schema';
import { adoptLegacyHandoffs, LEGACY_HANDOFF_REASON } from './handoff-schema';
import { snapshotDatabase } from './snapshot';
import { defaultStage, stages, type Stage } from '../shared/stages';

export const STAGE_MIGRATION_META_KEY = 'imt_stages_v1';
export const STAGES_LIVE_AT_META_KEY = 'stages_live_at';
export const STAGE_MIGRATION_REQUIRED_MESSAGE =
  'The stage migration has not run. Run `npm run stages:dry-run` and review the counts, then start once with IMT_STAGE_MIGRATION=apply.';

export const stageMigrationRules = [
  'R1',
  'R2',
  'R3',
  'R4',
  'R5',
  'R6',
  'R7',
  'R8',
  'R9',
  'R10',
  'R11',
  'R12',
  'R13',
] as const;
export type StageMigrationRule = (typeof stageMigrationRules)[number];

export const stageMigrationRuleTarget: Record<StageMigrationRule, Stage> = {
  R1: 'WON',
  R2: 'LOST',
  R3: 'LOST',
  R4: 'PROPOSAL',
  R5: 'CALL_BOOKED',
  R6: 'REPLIED',
  R7: 'REPLIED',
  R8: 'REPLIED',
  R9: 'CONTACTED',
  R10: 'NOT_A_FIT',
  R11: 'QUALIFIED',
  R12: 'ASSIGNED',
  R13: 'NEW',
};

export interface StageMigrationEntry {
  projectId: number;
  leadId: number;
  from: string;
  to: Stage;
  rule: StageMigrationRule;
  reason: string;
}

export interface StageMigrationCounts {
  total: number;
  written: number;
  handoffs: number;
  by_rule: Record<StageMigrationRule, number>;
  by_stage: Record<Stage, number>;
}

const CONTACTED_OUTREACH = new Set(['CONTACTED', 'BOUNCED', 'UNSUBSCRIBED', 'STOPPED']);

function classifyLead(row: {
  pipeline: string;
  outreach_status: string;
  status: string;
  assigned_to: number | null;
}): { to: Stage; rule: StageMigrationRule; reason: string } {
  const { pipeline, outreach_status: outreach, status, assigned_to: assignedTo } = row;
  if (pipeline === 'WON') return { to: 'WON', rule: 'R1', reason: '' };
  if (pipeline === 'LOST') return { to: 'LOST', rule: 'R2', reason: '' };
  if (pipeline === 'NOT_INTERESTED') return { to: 'LOST', rule: 'R3', reason: 'Not interested' };
  if (pipeline === 'PROPOSAL_SENT') return { to: 'PROPOSAL', rule: 'R4', reason: '' };
  if (pipeline === 'MEETING_BOOKED') return { to: 'CALL_BOOKED', rule: 'R5', reason: '' };
  if (pipeline === 'INTERESTED' || outreach === 'INTERESTED')
    return { to: 'REPLIED', rule: 'R6', reason: 'Given to Sales before IMT v2' };
  if (outreach === 'CONVERTED')
    return { to: 'REPLIED', rule: 'R7', reason: 'Given to Sales before IMT v2' };
  if (outreach === 'REPLIED') return { to: 'REPLIED', rule: 'R8', reason: '' };
  if (pipeline === 'CONTACTED' || CONTACTED_OUTREACH.has(outreach))
    return { to: 'CONTACTED', rule: 'R9', reason: '' };
  if (status === 'NOT_A_TARGET' || status === 'DISQUALIFIED')
    return { to: 'NOT_A_FIT', rule: 'R10', reason: '' };
  if (status === 'QUALIFIED') return { to: 'QUALIFIED', rule: 'R11', reason: '' };
  if (assignedTo !== null) return { to: 'ASSIGNED', rule: 'R12', reason: '' };
  return { to: 'NEW', rule: 'R13', reason: '' };
}

/**
 * Read-only planner for the one-time stage migration (works on a read-only SQLite connection).
 * Returns one entry per lead across every project (archived leads included). First matching rule
 * R1–R13 wins so the most advanced fact decides.
 */
export function planStageMigration(db: Database.Database): StageMigrationEntry[] {
  const hasEvents = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lead_status_events'").get(),
  );
  const leadCols = (
    db.prepare("SELECT name FROM pragma_table_info('leads')").all() as Array<{ name: string }>
  ).map((c) => c.name);
  const hasOutreach = leadCols.includes('outreach_status');
  const hasAssigned = leadCols.includes('assigned_to');

  const pipelineExpr = hasEvents
    ? `COALESCE((SELECT s.to_status FROM lead_status_events s WHERE s.lead_id=l.id AND s.project_id=l.project_id ORDER BY s.id DESC LIMIT 1), '${defaultStage}')`
    : `'${defaultStage}'`;
  const outreachExpr = hasOutreach ? 'l.outreach_status' : "'NOT_CONTACTED'";
  const assignedExpr = hasAssigned ? 'l.assigned_to' : 'NULL';

  const rows = db
    .prepare(
      `SELECT l.project_id, l.id, l.status, ${outreachExpr} AS outreach_status, ${assignedExpr} AS assigned_to, ${pipelineExpr} AS pipeline
       FROM leads l
       ORDER BY l.project_id, l.id`,
    )
    .all() as Array<{
    project_id: number;
    id: number;
    status: string;
    outreach_status: string;
    assigned_to: number | null;
    pipeline: string;
  }>;

  return rows.map((row) => {
    const decision = classifyLead(row);
    return {
      projectId: row.project_id,
      leadId: row.id,
      from: row.pipeline,
      to: decision.to,
      rule: decision.rule,
      reason: decision.reason,
    };
  });
}

export function summarizeStageMigration(plan: readonly StageMigrationEntry[]): StageMigrationCounts {
  const by_rule = Object.fromEntries(stageMigrationRules.map((r) => [r, 0])) as Record<
    StageMigrationRule,
    number
  >;
  const by_stage = Object.fromEntries(stages.map((s) => [s, 0])) as Record<Stage, number>;
  let written = 0;
  let handoffs = 0;
  for (const row of plan) {
    by_rule[row.rule]++;
    by_stage[row.to]++;
    if (row.to !== row.from) {
      written++;
      if (row.reason === LEGACY_HANDOFF_REASON) handoffs++;
    }
  }
  return { total: plan.length, written, handoffs, by_rule, by_stage };
}

/**
 * Applies the planned stage migration in one transaction: inserts one append-only row per lead
 * whose target stage differs from its current value, never modifying leads or earlier history,
 * and records the JSON counts under `meta.imt_stages_v1`.
 */
export function applyStageMigration(
  db: DB,
  plan: readonly StageMigrationEntry[],
): StageMigrationCounts {
  const counts = summarizeStageMigration(plan);
  db.transaction(() => {
    const stamp = now();
    const insert = db.prepare(
      `INSERT INTO lead_status_events
        (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
       VALUES (?,?,?,?,NULL,'IMT migration',?,'migration',?)`,
    );
    for (const row of plan) {
      if (row.to === row.from) continue;
      insert.run(row.projectId, row.leadId, row.from, row.to, stamp, row.reason);
    }
    const adoptedHandoffs = adoptLegacyHandoffs(db);
    counts.handoffs = adoptedHandoffs;
    db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run(
      STAGE_MIGRATION_META_KEY,
      JSON.stringify(counts),
    );
    if (plan.length > 0) {
      db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)').run(
        STAGES_LIVE_AT_META_KEY,
        stamp,
      );
    }
  })();
  return counts;
}

/**
 * Checks whether boot may proceed before any stage schema mutation or migration runs.
 * Stops boot with nothing written if leads exist, the migration has not run, and
 * `IMT_STAGE_MIGRATION=apply` is not set.
 */
export function assertStageMigrationAllowed(db: DB) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  if (!table.get('leads') || process.env.IMT_STAGE_MIGRATION === 'apply') return;
  if (table.get('meta') && db.prepare('SELECT 1 FROM meta WHERE key=?').get(STAGE_MIGRATION_META_KEY)) return;
  if (db.prepare('SELECT 1 FROM leads LIMIT 1').get()) {
    throw new Error(STAGE_MIGRATION_REQUIRED_MESSAGE);
  }
}

/**
 * Boot-time runner for the one-time stage migration (called from `openDatabase` after
 * `installStageSchema`).
 */
export function runStageMigration(db: DB, dataDir: string): StageMigrationCounts | null {
  if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(STAGE_MIGRATION_META_KEY)) {
    if (process.env.IMT_STAGE_MIGRATION === 'apply') {
      const adoptedHandoffs = adoptLegacyHandoffs(db);
      if (adoptedHandoffs > 0) {
        console.log(`[handoff] Adopted legacy Sales hand-offs (BEFORE_V2): ${adoptedHandoffs}`);
      }
      if (!db.prepare('SELECT 1 FROM meta WHERE key=?').get(BRAND_ADOPTION_META_KEY)) {
        const adopted = applyBrandAdoption(db);
        if (adopted.applied) {
          console.log(
            `[brands] Applied D7 brand adoption: fixed=${adopted.fixed} default_not_fixed=${adopted.default_not_fixed} untouched=${adopted.untouched}`,
          );
        }
      }
    }
    return null;
  }
  const leadCount = (db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n;
  if (leadCount === 0) {
    return applyStageMigration(db, []);
  }
  if (process.env.IMT_STAGE_MIGRATION !== 'apply') {
    throw new Error(STAGE_MIGRATION_REQUIRED_MESSAGE);
  }
  snapshotDatabase(db, dataDir, 'before-stage-migration');
  const plan = planStageMigration(db);
  const counts = applyStageMigration(db, plan);
  const perRule = stageMigrationRules
    .filter((rule) => counts.by_rule[rule] > 0)
    .map((rule) => `${rule}=${counts.by_rule[rule]}`)
    .join(' ');
  console.log(
    `[stages] Applied stage migration: total=${counts.total} written=${counts.written}` +
      (perRule ? ' ' + perRule : ''),
  );
  const adopted = applyBrandAdoption(db);
  if (adopted.applied) {
    console.log(
      `[brands] Applied D7 brand adoption: fixed=${adopted.fixed} default_not_fixed=${adopted.default_not_fixed} untouched=${adopted.untouched}`,
    );
  }
  return counts;
}
