import { stageSql } from './stage-sql';
import { beforeContactStages } from '../shared/intake';
import type Database from 'better-sqlite3';
import type { DB } from './database';

export const CAME_TO_US_META_KEY = 'came_to_us_v1';

export interface CameToUsBackfillPlan {
  submissions: number;
  leads_to_mark: number;
}

export interface CameToUsBackfillResult extends CameToUsBackfillPlan {
  applied: boolean;
  dry_run: boolean;
}

/**
 * Additive intake columns on `leads` (`intake_channel`, `intake_detail`, `came_to_us_at`) and the
 * append-only `lead_intake` table recording every inbound inquiry and campaign form submission.
 * Idempotent.
 */
export function installIntakeSchema(db: DB) {
  const columns = new Set(
    (
      db.prepare("SELECT name FROM pragma_table_info('leads')").all() as Array<{ name: string }>
    ).map((col) => col.name),
  );
  if (!columns.has('intake_channel'))
    db.exec("ALTER TABLE leads ADD COLUMN intake_channel TEXT NOT NULL DEFAULT ''");
  if (!columns.has('intake_detail'))
    db.exec("ALTER TABLE leads ADD COLUMN intake_detail TEXT NOT NULL DEFAULT ''");
  if (!columns.has('came_to_us_at'))
    db.exec('ALTER TABLE leads ADD COLUMN came_to_us_at TEXT');
  // Set when someone erases a contact, so a website check never brings that person back.
  if (!columns.has('contacts_erased_at')) db.transaction(() => {
    db.exec('ALTER TABLE leads ADD COLUMN contacts_erased_at TEXT');
    const mark = db.prepare('UPDATE leads SET contacts_erased_at=? WHERE project_id=? AND name=?');
    for (const row of db
      .prepare(
        "SELECT project_id,detail,created_at FROM audit_events WHERE action='lead.contact_removed'",
      )
      .all() as { project_id: number; detail: string; created_at: string }[])
      mark.run(
        row.created_at,
        row.project_id,
        row.detail.replace(/: \d+ researched contact\(s\) erased\.$/, ''),
      );
  })();

  db.exec(`
    CREATE INDEX IF NOT EXISTS leads_project_came_to_us
      ON leads(project_id, came_to_us_at) WHERE came_to_us_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS lead_intake (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      how TEXT NOT NULL CHECK(how IN ('CAMPAIGN_FORM','PHONE','EMAIL','TYPED')),
      campaign_id INTEGER REFERENCES campaigns(id),
      submission_id INTEGER REFERENCES campaign_submissions(id) ON DELETE SET NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_by_id INTEGER REFERENCES accounts(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS lead_intake_lead ON lead_intake(project_id, lead_id, id DESC);
  `);
}

const eligible = `l.came_to_us_at IS NULL AND l.archived_at IS NULL
  AND ${stageSql} IN ('${beforeContactStages.join("','")}')`;

/** Read-only planner for the one-time `came_to_us_v1` backfill from `campaign_submissions`. */
export function planCameToUsBackfill(db: Database.Database): CameToUsBackfillPlan {
  const submissions = (
    db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM campaign_submissions cs
         WHERE NOT EXISTS (
           SELECT 1 FROM lead_intake i WHERE i.submission_id = cs.id
         )`,
      )
      .get() as { n: number }
  ).n;
  const leadsToMark = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT cs.lead_id) AS n
         FROM campaign_submissions cs
         JOIN leads l ON l.id = cs.lead_id AND l.project_id = cs.project_id
         WHERE ${eligible}`,
      )
      .get() as { n: number }
  ).n;
  return { submissions, leads_to_mark: leadsToMark };
}

/**
 * One-time backfill (meta key `came_to_us_v1`, dry-run counts first, one transaction):
 * every `campaign_submissions` row gets a `lead_intake` row (`how='CAMPAIGN_FORM'`, `detail`
 * copied from `ask`, `created_at` kept), and `leads.came_to_us_at` is set for active companies before contact only.
 * Nothing else is touched.
 */
export function applyCameToUsBackfill(
  db: DB,
  options?: { dryRun?: boolean; log?: (line: string) => void },
): CameToUsBackfillResult {
  const log = options?.log ?? console.log;
  const dryRun = Boolean(options?.dryRun);

  if (!dryRun && db.prepare('SELECT 1 FROM meta WHERE key=?').get(CAME_TO_US_META_KEY)) {
    return { applied: false, dry_run: false, submissions: 0, leads_to_mark: 0 };
  }

  const plan = planCameToUsBackfill(db);
  const mode = dryRun ? 'dry-run' : 'apply';
  log(
    `[came-to-us:${mode}] submissions_to_backfill=${plan.submissions} leads_to_mark=${plan.leads_to_mark}`,
  );

  if (dryRun) {
    return { applied: false, dry_run: true, ...plan };
  }

  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(CAME_TO_US_META_KEY)) {
      return { applied: false, dry_run: false, submissions: 0, leads_to_mark: 0 };
    }
    db.prepare(
      `INSERT INTO lead_intake (
         project_id, lead_id, how, campaign_id, submission_id, detail, created_by_id, created_at
       )
       SELECT
         cs.project_id,
         cs.lead_id,
         'CAMPAIGN_FORM',
         cs.campaign_id,
         cs.id,
         substr(cs.ask, 1, 1000),
         NULL,
         cs.created_at
       FROM campaign_submissions cs
       WHERE NOT EXISTS (
         SELECT 1 FROM lead_intake i WHERE i.submission_id = cs.id
       )
       ORDER BY cs.id ASC`,
    ).run();

    db.prepare(
      `UPDATE leads AS l
       SET came_to_us_at = (
         SELECT MIN(cs.created_at)
         FROM campaign_submissions cs
         WHERE cs.lead_id = l.id AND cs.project_id = l.project_id
       )
       WHERE ${eligible}
         AND EXISTS (
           SELECT 1 FROM campaign_submissions cs
           WHERE cs.lead_id = l.id AND cs.project_id = l.project_id
         )`,
    ).run();

    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(
      CAME_TO_US_META_KEY,
      JSON.stringify(plan),
    );
    return { applied: true, dry_run: false, ...plan };
  })();
}
