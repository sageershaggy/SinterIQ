import { hasPlan } from './limits';
import type Database from 'better-sqlite3';
import { now, type DB } from './database';
import {
  defaultStage,
  isStage,
  legacyStatusToStage,
  stageRank,
  type LegacyStatus,
  type Stage,
} from '../shared/stages';
import type { Brand } from '../shared/brands';
import { parseVoiceKitJson } from '../shared/brand-voice';

export const BRANDS_SEED_META_KEY = 'brands_v1';
export const BRAND_ADOPTION_META_KEY = 'brand_adoption_v1';

const CONTACTED_OR_LATER_STAGES: readonly Stage[] = [
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'PROPOSAL',
  'WON',
  'LOST',
  'LATER',
];

export function isContactedOrLater(stage: Stage): boolean {
  if (stage === 'LATER') return true;
  const rank = stageRank[stage];
  return rank !== undefined && rank >= (stageRank.CONTACTED as number);
}

export interface ProjectBrandAdoptionCounts {
  project_id: number;
  project_name: string;
  from_email: string;
  fixed: number;
  default_not_fixed: number;
  untouched: number;
}

export interface BrandAdoptionPlan {
  fixed: number;
  default_not_fixed: number;
  untouched: number;
  projects: ProjectBrandAdoptionCounts[];
}

export interface BrandAdoptionResult extends BrandAdoptionPlan {
  applied: boolean;
}

/**
 * Installs the workspace-level `brands` table, additive lead columns (`brand_id`,
 * `brand_fixed_at`), and seeds the two initial brands once (guarded by `meta.brands_v1`).
 */
export function installBrandSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS brands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
      services_json TEXT NOT NULL DEFAULT '[]',
      colour TEXT NOT NULL DEFAULT '#2f6f4e' CHECK(colour GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
      sort_order INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS brands_name_active ON brands(lower(trim(name))) WHERE archived_at IS NULL;
  `);

  const brandCols = db.prepare('SELECT name FROM pragma_table_info(?)').all('brands') as Array<{
    name: string;
  }>;
  if (!brandCols.some((c) => c.name === 'voice_kit_json')) {
    db.exec("ALTER TABLE brands ADD COLUMN voice_kit_json TEXT NOT NULL DEFAULT '{}'");
  }

  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('leads') as Array<{
    name: string;
  }>;
  if (!columns.some((c) => c.name === 'brand_id')) {
    db.exec('ALTER TABLE leads ADD COLUMN brand_id INTEGER REFERENCES brands(id)');
  }
  if (!columns.some((c) => c.name === 'brand_fixed_at')) {
    db.exec('ALTER TABLE leads ADD COLUMN brand_fixed_at TEXT');
  }

  // Seed once, only when brands is empty, guarded by meta key brands_v1 (D4).
  if (!db.prepare('SELECT 1 FROM meta WHERE key=?').get(BRANDS_SEED_META_KEY)) {
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(BRANDS_SEED_META_KEY)) return;
      const existing = (db.prepare('SELECT COUNT(*) n FROM brands').get() as { n: number }).n;
      const stamp = now();
      if (existing === 0 && !hasPlan(db)) {
        const insert = db.prepare(
          `INSERT INTO brands (name,services_json,colour,sort_order,archived_at,created_by,created_at,updated_at)
           VALUES (?,?,?,?,NULL,'IMT',?,?)`,
        );
        insert.run(
          'Innovista Digital',
          JSON.stringify(['AI Lead Desk', 'Growth Desk', 'Build Desk', 'Launch Kit + Care']),
          '#2f6f4e',
          0,
          stamp,
          stamp,
        );
        insert.run(
          'Second brand',
          JSON.stringify(['Partner Desk', 'IMT Lead Engine']),
          '#b45309',
          1,
          stamp,
          stamp,
        );
      }
      db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run(BRANDS_SEED_META_KEY, stamp);
    })();
  }
}

export function serializeBrandRow(row: {
  id: number;
  name: string;
  services_json: string;
  colour: string;
  sort_order: number;
  archived_at: string | null;
  voice_kit_json?: string | null;
}): Brand {
  let services: string[] = [];
  try {
    const parsed = JSON.parse(row.services_json);
    if (Array.isArray(parsed)) {
      services = parsed.filter((s): s is string => typeof s === 'string');
    }
  } catch {
    services = [];
  }
  return {
    id: row.id,
    name: row.name,
    services,
    colour: row.colour,
    sort_order: row.sort_order,
    archived_at: row.archived_at ?? null,
    voice_kit: parseVoiceKitJson(row.voice_kit_json),
  };
}

/** Active brands in order (`sort_order`, then `id`). */
export function listActiveBrands(db: DB): Brand[] {
  const rows = db
    .prepare(
      'SELECT id,name,services_json,colour,sort_order,archived_at,voice_kit_json FROM brands WHERE archived_at IS NULL ORDER BY sort_order ASC, id ASC',
    )
    .all() as Array<{
    id: number;
    name: string;
    services_json: string;
    colour: string;
    sort_order: number;
    archived_at: string | null;
    voice_kit_json: string;
  }>;
  return rows.map(serializeBrandRow);
}

/** Default brand: the active brand with the lowest `sort_order`, then `id`. */
export function getDefaultBrand(db: DB): Brand | null {
  const row = db
    .prepare(
      'SELECT id,name,services_json,colour,sort_order,archived_at,voice_kit_json FROM brands WHERE archived_at IS NULL ORDER BY sort_order ASC, id ASC LIMIT 1',
    )
    .get() as
    | {
        id: number;
        name: string;
        services_json: string;
        colour: string;
        sort_order: number;
        archived_at: string | null;
        voice_kit_json: string;
      }
    | undefined;
  return row ? serializeBrandRow(row) : null;
}

function normalizeStage(raw: string): Stage {
  if (isStage(raw)) return raw;
  if (raw in legacyStatusToStage) return legacyStatusToStage[raw as LegacyStatus];
  return defaultStage;
}

/**
 * Read-only D7 planner (works on a read-only SQLite connection, before or after the stage
 * migration). Optional `stageOverrides` (keyed by `${projectId}:${leadId}`) lets the dry-run CLI
 * preview D7 against the stages that 1.2's stage migration will write.
 */
export function planBrandAdoption(
  db: Database.Database,
  stageOverrides?: ReadonlyMap<string, Stage>,
): BrandAdoptionPlan {
  const hasLeads = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='leads'").get(),
  );
  if (!hasLeads) return { fixed: 0, default_not_fixed: 0, untouched: 0, projects: [] };

  const leadCols = (
    db.prepare("SELECT name FROM pragma_table_info('leads')").all() as Array<{ name: string }>
  ).map((c) => c.name);
  const hasBrandId = leadCols.includes('brand_id');

  const hasEmails = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='email_messages'").get(),
  );
  const hasEvents = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lead_status_events'").get(),
  );
  const hasProjects = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get(),
  );
  const hasMailboxes = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_mailboxes'").get(),
  );

  const projectNames = new Map<number, string>();
  if (hasProjects) {
    const pRows = db.prepare('SELECT id, name FROM projects ORDER BY id').all() as Array<{
      id: number;
      name: string;
    }>;
    for (const p of pRows) projectNames.set(p.id, p.name);
  }

  const mailboxes = new Map<number, string>();
  if (hasMailboxes) {
    const mRows = db
      .prepare('SELECT project_id, from_email FROM project_mailboxes')
      .all() as Array<{ project_id: number; from_email: string }>;
    for (const m of mRows) mailboxes.set(m.project_id, m.from_email || '');
  }

  const brandExpr = hasBrandId ? 'l.brand_id' : 'NULL';
  const sentExpr = hasEmails
    ? "EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=l.project_id AND m.lead_id=l.id AND m.status='SENT')"
    : '0';
  const stageExpr = hasEvents
    ? `COALESCE((SELECT s.to_status FROM lead_status_events s WHERE s.lead_id=l.id AND s.project_id=l.project_id ORDER BY s.id DESC LIMIT 1), '${defaultStage}')`
    : `'${defaultStage}'`;

  const rows = db
    .prepare(
      `SELECT l.project_id, l.id, ${brandExpr} AS brand_id, ${sentExpr} AS has_sent, ${stageExpr} AS stage
       FROM leads l
       ORDER BY l.project_id, l.id`,
    )
    .all() as Array<{
    project_id: number;
    id: number;
    brand_id: number | null;
    has_sent: number;
    stage: string;
  }>;

  const byProject = new Map<number, ProjectBrandAdoptionCounts>();
  const ensureProject = (projectId: number) => {
    let entry = byProject.get(projectId);
    if (!entry) {
      entry = {
        project_id: projectId,
        project_name: projectNames.get(projectId) ?? 'Project #' + projectId,
        from_email: mailboxes.get(projectId) ?? '',
        fixed: 0,
        default_not_fixed: 0,
        untouched: 0,
      };
      byProject.set(projectId, entry);
    }
    return entry;
  };

  let fixed = 0;
  let default_not_fixed = 0;
  let untouched = 0;

  for (const row of rows) {
    const proj = ensureProject(row.project_id);
    if (row.brand_id !== null) {
      untouched++;
      proj.untouched++;
      continue;
    }
    if (row.has_sent) {
      fixed++;
      proj.fixed++;
      continue;
    }
    const override = stageOverrides?.get(`${row.project_id}:${row.id}`);
    const stage = override ?? normalizeStage(row.stage);
    if (isContactedOrLater(stage)) {
      default_not_fixed++;
      proj.default_not_fixed++;
    } else {
      untouched++;
      proj.untouched++;
    }
  }

  return {
    fixed,
    default_not_fixed,
    untouched,
    projects: [...byProject.values()].sort((a, b) => a.project_id - b.project_id),
  };
}

/**
 * Applies D7 brand adoption in one transaction, guarded by `meta.brand_adoption_v1`:
 * 1. Leads with at least one SENT email -> `brand_id = default`, `brand_fixed_at = MIN(created_at)`.
 * 2. Leads without SENT email whose stage is CONTACTED or later (including LATER, excluding NOT_A_FIT)
 *    -> `brand_id = default`, `brand_fixed_at` left NULL.
 * 3. Every other lead -> untouched.
 */
export function applyBrandAdoption(db: DB): BrandAdoptionResult {
  if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(BRAND_ADOPTION_META_KEY)) {
    return { applied: false, fixed: 0, default_not_fixed: 0, untouched: 0, projects: [] };
  }
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(BRAND_ADOPTION_META_KEY)) {
      return { applied: false, fixed: 0, default_not_fixed: 0, untouched: 0, projects: [] };
    }
    const def = getDefaultBrand(db);
    if (!def) throw new Error('No active brand exists for brand adoption.');

    const plan = planBrandAdoption(db);

    db.prepare(
      `UPDATE leads SET brand_id=?,
         brand_fixed_at=(SELECT MIN(m.created_at) FROM email_messages m
                         WHERE m.project_id=leads.project_id AND m.lead_id=leads.id AND m.status='SENT')
       WHERE brand_id IS NULL AND EXISTS (SELECT 1 FROM email_messages m
         WHERE m.project_id=leads.project_id AND m.lead_id=leads.id AND m.status='SENT')`,
    ).run(def.id);

    const stageList = CONTACTED_OR_LATER_STAGES.map((s) => `'${s}'`).join(',');
    db.prepare(
      `UPDATE leads SET brand_id=?
       WHERE brand_id IS NULL AND (
         COALESCE((SELECT s.to_status FROM lead_status_events s
                   WHERE s.lead_id=leads.id AND s.project_id=leads.project_id
                   ORDER BY s.id DESC LIMIT 1), '${defaultStage}')
         IN (${stageList})
       )`,
    ).run(def.id);

    db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run(
      BRAND_ADOPTION_META_KEY,
      JSON.stringify({
        fixed: plan.fixed,
        default_not_fixed: plan.default_not_fixed,
        untouched: plan.untouched,
      }),
    );

    return { applied: true, ...plan };
  })();
}
