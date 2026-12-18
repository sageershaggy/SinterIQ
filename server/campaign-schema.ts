import type Database from 'better-sqlite3';
import type { DB } from './database';

export const LANE_CHANNEL_META_KEY = 'lane_channel_v1';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

export interface LaneChannelBackfillPlan {
  total: number;
  to_database: number;
  to_online_search: number;
  untouched: number;
}

export interface LaneChannelBackfillResult extends LaneChannelBackfillPlan {
  applied: boolean;
  dry_run: boolean;
}

/**
 * Installs the `campaigns` table and additive `leads.campaign_id`, `leads.lane`, `leads.channel`
 * columns with their indexes. Idempotent.
 */
export function installCampaignSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      name TEXT NOT NULL,
      channel TEXT NOT NULL,
      brand_id INTEGER NOT NULL REFERENCES brands(id),
      service TEXT NOT NULL,
      lane TEXT NOT NULL,
      headline TEXT NOT NULL DEFAULT '',
      intro TEXT NOT NULL DEFAULT '',
      consent_text TEXT NOT NULL,
      privacy_url TEXT NOT NULL DEFAULT '',
      assign_to INTEGER REFERENCES accounts(id),
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','LIVE','PAUSED')),
      daily_cap INTEGER NOT NULL DEFAULT 200 CHECK(daily_cap BETWEEN 1 AND 2000),
      token_hash TEXT NOT NULL UNIQUE,
      token_enc TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      created_by_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS campaigns_project_name
      ON campaigns(project_id, lower(name));
    CREATE INDEX IF NOT EXISTS campaigns_project ON campaigns(project_id, id DESC);
  `);

  for (const [column, definition] of [
    ['campaign_id', 'INTEGER REFERENCES campaigns(id)'],
    ['lane', 'TEXT'],
    ['channel', 'TEXT'],
  ] as const) {
    if (!hasColumn(db, 'leads', column)) {
      db.exec(`ALTER TABLE leads ADD COLUMN ${column} ${definition}`);
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS leads_project_lane ON leads(project_id, lane);
    CREATE INDEX IF NOT EXISTS leads_project_channel ON leads(project_id, channel);
    CREATE INDEX IF NOT EXISTS leads_campaign ON leads(campaign_id) WHERE campaign_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS leads_project_contact_email
      ON leads(project_id, lower(contact_email)) WHERE contact_email <> '';

    CREATE TABLE IF NOT EXISTS campaign_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
      campaign_revision INTEGER NOT NULL,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      outcome TEXT NOT NULL CHECK(outcome IN ('CREATED','DUPLICATE')),
      company TEXT NOT NULL,
      contact_name TEXT NOT NULL DEFAULT '',
      contact_email TEXT NOT NULL DEFAULT '',
      contact_phone TEXT NOT NULL DEFAULT '',
      ask TEXT NOT NULL DEFAULT '',
      consent_text TEXT NOT NULL,
      consent_at TEXT NOT NULL,
      erased_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS campaign_submissions_campaign
      ON campaign_submissions(project_id, campaign_id, id DESC);
    CREATE INDEX IF NOT EXISTS campaign_submissions_day
      ON campaign_submissions(campaign_id, created_at);
    CREATE INDEX IF NOT EXISTS campaign_submissions_lead
      ON campaign_submissions(project_id, lead_id);

    CREATE TABLE IF NOT EXISTS campaign_form_stats (
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
      project_id INTEGER NOT NULL REFERENCES projects(id),
      day TEXT NOT NULL,
      created INTEGER NOT NULL DEFAULT 0,
      duplicate INTEGER NOT NULL DEFAULT 0,
      spam INTEGER NOT NULL DEFAULT 0,
      invalid INTEGER NOT NULL DEFAULT 0,
      refused INTEGER NOT NULL DEFAULT 0,
      capped INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (campaign_id, day)
    );
  `);

  // W3-A additive columns on campaigns (type, start/end dates, actual cost & currency).
  for (const [column, definition] of [
    ['campaign_type', "TEXT NOT NULL DEFAULT 'AD'"],
    ['start_date', 'TEXT'],
    ['end_date', 'TEXT'],
    ['actual_cost', 'REAL'],
    ['cost_currency', "TEXT NOT NULL DEFAULT 'USD'"],
  ] as const) {
    if (!hasColumn(db, 'campaigns', column)) {
      db.exec(`ALTER TABLE campaigns ADD COLUMN ${column} ${definition}`);
    }
  }

  // W3-A multi-campaign join table (`leads.campaign_id` stays as "first campaign").
  db.exec(`
    CREATE TABLE IF NOT EXISTS campaign_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      member_status TEXT NOT NULL DEFAULT 'ADDED'
        CHECK(member_status IN ('ADDED','CONTACTED','REPLIED','POSITIVE','WON')),
      status_override INTEGER NOT NULL DEFAULT 0,
      added_by_id INTEGER REFERENCES accounts(id),
      added_by TEXT NOT NULL DEFAULT '',
      added_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, campaign_id, lead_id)
    );
    CREATE INDEX IF NOT EXISTS campaign_members_campaign
      ON campaign_members(project_id, campaign_id, id DESC);
    CREATE INDEX IF NOT EXISTS campaign_members_lead
      ON campaign_members(project_id, lead_id, added_at ASC, id ASC);

    INSERT OR IGNORE INTO campaign_members
      (project_id, campaign_id, lead_id, member_status, status_override, added_by_id, added_by, added_at, updated_at)
    SELECT l.project_id, l.campaign_id, l.id, 'ADDED', 0, NULL, 'IMT', l.created_at, l.created_at
    FROM leads l
    JOIN campaigns c ON c.id = l.campaign_id AND c.project_id = l.project_id
    WHERE l.campaign_id IS NOT NULL;

    CREATE TRIGGER IF NOT EXISTS leads_after_insert_campaign_member
    AFTER INSERT ON leads
    WHEN NEW.campaign_id IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO campaign_members
        (project_id, campaign_id, lead_id, member_status, status_override, added_by_id, added_by, added_at, updated_at)
      VALUES (NEW.project_id, NEW.campaign_id, NEW.id, 'ADDED', 0, NULL, 'IMT', NEW.created_at, NEW.created_at);
    END;

    CREATE TRIGGER IF NOT EXISTS leads_after_update_campaign_member
    AFTER UPDATE OF campaign_id ON leads
    WHEN NEW.campaign_id IS NOT NULL AND (OLD.campaign_id IS NULL OR OLD.campaign_id <> NEW.campaign_id)
    BEGIN
      INSERT OR IGNORE INTO campaign_members
        (project_id, campaign_id, lead_id, member_status, status_override, added_by_id, added_by, added_at, updated_at)
      VALUES (NEW.project_id, NEW.campaign_id, NEW.id, 'ADDED', 0, NULL, 'IMT', NEW.updated_at, NEW.updated_at);
    END;
  `);
}

/** Read-only planner for the one-time lane/channel backfill. Never guesses a lane. */
export function planLaneChannelBackfill(db: Database.Database): LaneChannelBackfillPlan {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN channel IS NULL AND created_via = 'import' THEN 1 ELSE 0 END), 0) AS to_database,
         COALESCE(SUM(CASE WHEN channel IS NULL AND created_via = 'discovery' THEN 1 ELSE 0 END), 0) AS to_online_search
       FROM leads`,
    )
    .get() as { total: number; to_database: number; to_online_search: number };
  return {
    total: row.total,
    to_database: row.to_database,
    to_online_search: row.to_online_search,
    untouched: row.total - row.to_database - row.to_online_search,
  };
}

/**
 * One-time backfill of `leads.channel` from `created_via` (`import` -> Database,
 * `discovery` -> Online search), leaving all other channels and every `lane` NULL.
 * Prints counts per row, then applies in one transaction guarded by `meta.lane_channel_v1`.
 */
export function applyLaneChannelBackfill(
  db: DB,
  options?: { dryRun?: boolean; log?: (line: string) => void },
): LaneChannelBackfillResult {
  const log = options?.log ?? console.log;
  const dryRun = Boolean(options?.dryRun);

  if (!dryRun && db.prepare('SELECT 1 FROM meta WHERE key=?').get(LANE_CHANNEL_META_KEY)) {
    return {
      applied: false,
      dry_run: false,
      total: 0,
      to_database: 0,
      to_online_search: 0,
      untouched: 0,
    };
  }

  const plan = planLaneChannelBackfill(db);
  const mode = dryRun ? 'dry-run' : 'apply';
  log(
    `[lane-channel:${mode}] total=${plan.total} import->Database=${plan.to_database} discovery->Online search=${plan.to_online_search} untouched=${plan.untouched} (lane left NULL for all)`,
  );

  if (dryRun) {
    return { applied: false, dry_run: true, ...plan };
  }

  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(LANE_CHANNEL_META_KEY)) {
      return {
        applied: false,
        dry_run: false,
        total: 0,
        to_database: 0,
        to_online_search: 0,
        untouched: 0,
      };
    }
    db.prepare(
      "UPDATE leads SET channel='Database' WHERE channel IS NULL AND created_via='import'",
    ).run();
    db.prepare(
      "UPDATE leads SET channel='Online search' WHERE channel IS NULL AND created_via='discovery'",
    ).run();
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(
      LANE_CHANNEL_META_KEY,
      JSON.stringify(plan),
    );
    return { applied: true, dry_run: false, ...plan };
  })();
}
