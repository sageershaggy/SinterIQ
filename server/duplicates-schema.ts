import type { DB } from './database';
import { snapshotDatabase } from './snapshot';

// Read the installed schema, since installations can be several releases behind
// and some ledgers deliberately retain IDs without a foreign key.
function seedLeadSequence(db: DB, rebuilt = false) {
  const sequence = Number(
    db.prepare("SELECT seq FROM sqlite_sequence WHERE name='leads'").pluck().get() ?? 0,
  );
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'")
    .get();
  const marker =
    hasMeta && db.prepare("SELECT value FROM meta WHERE key='lead_id_floor_v1'").pluck().get();
  if (!rebuilt && Number(marker) > 0 && sequence >= Number(marker)) return;
  const live = Number(db.prepare('SELECT max(id) FROM leads').pluck().get());
  let high = Math.max(sequence, live, Number(marker || 0));
  const columns = db
    .prepare(
      `
    SELECT s.name AS tbl, c.name AS col, f."table" AS parent
    FROM sqlite_schema s JOIN pragma_table_info(s.name) c
    LEFT JOIN pragma_foreign_key_list(s.name) f ON f."from"=c.name
    WHERE s.type='table' AND s.name NOT LIKE 'sqlite_%'
  `,
    )
    .all() as { tbl: string; col: string; parent: string | null }[];
  const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
  for (const { tbl, col, parent } of columns) {
    const field = quote(col);
    const table = quote(tbl);
    if (
      parent === 'leads' ||
      /(?:^|_)(?:lead|company)(?:_[ab])?_id$/i.test(col) ||
      (/merge/i.test(tbl) && /^(?:drop|keep|winner|loser|survivor|removed)_id$/.test(col))
    ) {
      const value = db.prepare(`SELECT max(${field}) FROM ${table}`).pluck().get();
      if (Number.isSafeInteger(Number(value))) high = Math.max(high, Number(value));
    }
    const audit = tbl === 'audit_events' && col === 'detail';
    if (
      audit ||
      (tbl === 'lead_field_history' && col === 'evidence') ||
      (tbl === 'lead_status_events' && col === 'reason')
    ) {
      const filter = audit
        ? "instr(detail,'#')>0 OR json_valid(detail)"
        : `${field} LIKE 'Merged%company #%'`;
      for (const text of db
        .prepare(`SELECT ${field} FROM ${table} WHERE ${filter}`)
        .pluck()
        .iterate()) {
        // Includes both "(#id)" entries in a merge and "Pair #a and #b".
        for (const match of String(text).matchAll(
          /(?:(?:\b(?:lead|company|pair|and)\s+|\()#|"(?:lead|company)_?id"\s*:\s*)(\d+)\b/gi,
        )) {
          if (Number.isSafeInteger(Number(match[1]))) high = Math.max(high, Number(match[1]));
        }
      }
    }
    if (
      col === 'lead_ids_json' ||
      (tbl === 'assistant_messages' && col === 'links_json') ||
      (tbl === 'assistant_actions' && col === 'plan_json')
    ) {
      const id = db
        .prepare(
          `SELECT max(j.atom) FROM ${table} t,
        json_tree(CASE WHEN json_valid(t.${field}) THEN t.${field} END) j
        WHERE j.type='integer' AND (? OR j.key IN ('lead_id','company_id','leadId','companyId')
          OR j.path IN ('$.company_ids','$.lead_ids','$.company.remaining_ids')
          OR (j.key='id' AND (j.path GLOB '$.rows[[]*' OR j.path GLOB '$.company.details[[]*')))`,
        )
        .pluck()
        .get(Number(col === 'lead_ids_json'));
      if (Number.isSafeInteger(Number(id))) high = Math.max(high, Number(id));
    }
  }
  // A pre-migration deletion can have left no trace. Reserve a gap once on
  // existing workspaces, never on a fresh install or on subsequent restarts.
  if (
    (rebuilt && !hasMeta && high === live) ||
    (!marker && hasMeta && db.prepare("SELECT 1 FROM meta WHERE key='initialized'").get())
  )
    high = Math.max(high, live + 1_000_000);
  if (high > sequence) {
    if (!db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='leads'").run(high).changes)
      db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('leads',?)").run(high);
  }
  if (hasMeta)
    db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('lead_id_floor_v1',?)").run(
      String(high),
    );
}

// A completed merge consumes the dropped ID permanently. On existing databases
// preserve all installed lead columns, indexes, triggers and child references.
export function preventLeadIdReuse(db: DB, dataDir: string) {
  const schema = () =>
    db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='leads'")
      .pluck()
      .get() as string;
  if (/\bAUTOINCREMENT\b/i.test(schema())) {
    db.transaction(() => seedLeadSequence(db)).immediate();
    return;
  }
  snapshotDatabase(db, dataDir, 'before-lead-ids');
  const foreignKeys = db.pragma('foreign_keys', { simple: true });
  const legacyAlter = db.pragma('legacy_alter_table', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.transaction(() => {
      const sql = schema();
      if (/\bAUTOINCREMENT\b/i.test(sql)) return seedLeadSequence(db);
      const primaryKey = /\bid\s+INTEGER\s+PRIMARY\s+KEY\b/i;
      if (!primaryKey.test(sql)) throw new Error('Unexpected leads primary key.');
      const objects = db
        .prepare(
          "SELECT sql FROM sqlite_schema WHERE tbl_name='leads' AND type IN ('index','trigger') AND sql IS NOT NULL",
        )
        .pluck()
        .all() as string[];
      const issues = () =>
        (db.pragma('foreign_key_check') as unknown[]).map((row) => JSON.stringify(row));
      const before = new Set(issues());
      const count = () => db.prepare('SELECT count(*) FROM leads').pluck().get();
      const originalCount = count();
      db.exec('ALTER TABLE leads RENAME TO leads_before_autoincrement');
      db.exec(sql.replace(primaryKey, '$& AUTOINCREMENT'));
      db.exec('INSERT INTO leads SELECT * FROM leads_before_autoincrement');
      db.exec('DROP TABLE leads_before_autoincrement');
      for (const definition of objects) db.exec(definition);
      seedLeadSequence(db, true);
      if (count() !== originalCount || issues().some((issue) => !before.has(issue)))
        throw new Error('Lead ID migration failed foreign key validation.');
    }).immediate();
  } finally {
    db.pragma('legacy_alter_table = ' + (legacyAlter ? 'ON' : 'OFF'));
    db.pragma('foreign_keys = ' + (foreignKeys ? 'ON' : 'OFF'));
  }
}

/**
 * Additive schema for duplicate review decisions (`duplicate_decisions`).
 * Canonical pair ordering (`lead_a_id < lead_b_id`) prevents duplicate rows for (A, B) vs (B, A).
 * Both `project_id` and `lead_*_id` carry foreign keys so project deletion and lead deletion
 * clean up automatically.
 */
export function installDuplicatesSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS duplicate_decisions (
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_a_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      lead_b_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      decision TEXT NOT NULL CHECK(decision IN ('DIFFERENT','LATER')),
      decided_by_id INTEGER REFERENCES accounts(id),
      decided_by TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      PRIMARY KEY (project_id, lead_a_id, lead_b_id),
      CHECK (lead_a_id < lead_b_id)
    );
    CREATE INDEX IF NOT EXISTS duplicate_decisions_project
      ON duplicate_decisions(project_id, decision);
  `);
}
