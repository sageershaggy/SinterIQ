import type { DB } from './database';
import { snapshotDatabase } from './snapshot';

const reserve = 1_000_000;
const maxFloor = Number.MAX_SAFE_INTEGER - reserve;
const validFloor = (id: number) => Number.isSafeInteger(id) && id >= 0 && id <= maxFloor;

// Capture only the fixed ID positions written by each action. Company names
// and unrelated audit details can themselves contain arbitrary "#123" text.
// Quotes in legacy names were not escaped. Reject ambiguous embedded ID markers.
const merge = /^Merged "(?:(?!\(#\d+\))[\s\S])*" \(#(\d+)\) into "(?:(?!\(#\d+\))[\s\S])*" \(#(\d+)\)\.$/;
const pair = /^Pair #(\d+) and #(\d+)$/;
const deal = /^Company #(\d+), deal #\d+, [a-z_]+(?:, [a-z_]+)*$/;
const auditReferences = new Map([
  ['leads.merged', merge],
  ['duplicates.marked_different', pair],
  ['duplicates.decided_later', pair],
  ['sales.opportunity_closed', /^Company #(\d+), deal #\d+, (?:WON|LOST)$/],
  ['sales.deal_fields_updated', deal],
  ['sales.opportunity_created', deal],
  ['mailbox.reply_classified', /^Lead #(\d+), message #\d+: [A-Z_]+$/],
  ['mailbox.reply_handled', /^Lead #(\d+), message #\d+$/],
  [
    'intake.overdue_escalated',
    /^Company #(\d+) waited (?:\d+ min|\d+h(?: \d+m)?) without owner action\.$/,
  ],
]);

// These ledgers intentionally have no foreign key to the deleted company.
const retainedIds = new Set([
  'email_bounces.lead_id',
  'email_deliveries.lead_id',
  'qualification_jobs.current_lead_id',
]);

// SQLite quotes JSON keys containing underscores in json_tree.fullkey.
const jsonReferences = new Map([
  ['assistant_messages.links_json', /^\$\[\d+\]\."?company_id"?$/],
  [
    'assistant_actions.plan_json',
    /^\$\.(?:steps\[\d+\]\."?lead_id"?|company\.details\[\d+\]\.id|company\.seed\.id|company\."?remaining_ids"?\[\d+\])$/,
  ],
  ['rule_suggestions.lead_ids_json', /^\$\.(?:positive|negative)\[\d+\]$/],
]);

// Read the installed schema, since installations can be several releases behind
// and some ledgers deliberately retain IDs without a foreign key.
function seedLeadSequence(db: DB, rebuilt = false) {
  const sequence = Number(
    db.prepare("SELECT seq FROM sqlite_sequence WHERE name='leads'").pluck().get() ?? 0,
  );
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'")
    .get();
  // Recheck v1 installations once for missed quoted names. Preserve their
  // reserved gap and never lower a sequence that may have issued IDs.
  const readFloor = (key: string) =>
    hasMeta && db.prepare('SELECT value FROM meta WHERE key=?').pluck().get(key);
  const checked = readFloor('lead_id_floor_v2');
  const marker = checked ?? readFloor('lead_id_floor_v1');
  const floor = Number(marker || 0);
  if (!validFloor(sequence) || !validFloor(floor)) return;
  if (!rebuilt && checked && sequence >= floor) return;
  const live = Number(db.prepare('SELECT max(id) FROM leads').pluck().get());
  let high = Math.max(sequence, live, floor);
  const columns = db
    .prepare(
      `
    SELECT s.name AS tbl, c.name AS col, c.type AS type, f."table" AS parent
    FROM sqlite_schema s JOIN pragma_table_info(s.name) c
    LEFT JOIN pragma_foreign_key_list(s.name) f ON f."from"=c.name
    WHERE s.type='table' AND s.name NOT LIKE 'sqlite_%'
  `,
    )
    .all() as { tbl: string; col: string; type: string; parent: string | null }[];
  const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
  for (const { tbl, col, type, parent } of columns) {
    const column = tbl + '.' + col;
    const field = quote(col);
    const table = quote(tbl);
    if (/^(?:INT|INTEGER)$/i.test(type) && (parent === 'leads' || retainedIds.has(column))) {
      const value = db
        .prepare(`SELECT max(${field}) FROM ${table} WHERE typeof(${field})='integer'`)
        .pluck()
        .get();
      high = Math.max(high, Number(value));
    }
    const has = (name: string) => columns.some((c) => c.tbl === tbl && c.col === name);
    if (tbl === 'audit_events' && col === 'detail') {
      // Older detail-only histories support just the exact merge format.
      const action = has('action') ? 'action' : "'leads.merged'";
      const rows = db.prepare(
        `SELECT ${action} AS kind, detail FROM audit_events WHERE instr(detail,'#')>0`,
      );
      for (const { kind, detail } of rows.iterate() as Iterable<{ kind: string; detail: string }>) {
        const match = auditReferences.get(kind)?.exec(detail);
        if (match) high = Math.max(high, ...match.slice(1).map(Number));
      }
    }
    if (
      (tbl === 'lead_field_history' && col === 'evidence') ||
      (tbl === 'lead_status_events' && col === 'reason')
    ) {
      const pattern =
        col === 'reason'
          ? /^Merged duplicate company #(\d+)$/
          : /^Merged from duplicate company #(\d+)(?: \([\s\S]*\))?$/;
      const origin = col === 'evidence' && has('origin') ? " AND origin='person'" : '';
      const rows = db
        .prepare(`SELECT ${field} FROM ${table} WHERE ${field} LIKE 'Merged%company #%'${origin}`)
        .pluck();
      for (const value of rows.iterate()) {
        const match = pattern.exec(String(value));
        if (match) high = Math.max(high, Number(match[1]));
      }
    }
    const path = jsonReferences.get(column);
    if (path) {
      // For campaign and training plans rows[].id refers to a different object.
      const kind = tbl === 'assistant_actions' && has('kind') ? 't.kind' : 'NULL';
      const ids = db
        .prepare(
          `SELECT ${kind} AS kind, j.fullkey, j.atom FROM ${table} t,
        json_tree(CASE WHEN json_valid(t.${field}) THEN t.${field} END) j
        WHERE j.type='integer'`,
        )
        .iterate() as Iterable<{ kind: string | null; fullkey: string; atom: number }>;
      for (const { kind, fullkey, atom } of ids) {
        const companyRow =
          kind &&
          /^(?:call|next_step|stage|later|handoff|reopen|sequence|draft|decline)$/.test(kind) &&
          /^\$\.rows\[\d+\]\.id$/.test(fullkey);
        if (companyRow || path.test(fullkey)) high = Math.max(high, atom);
      }
    }
  }
  // A pre-migration deletion can have left no trace. Reserve a gap once on
  // existing workspaces, never on a fresh install or on subsequent restarts.
  if (
    (rebuilt && !hasMeta && high === live) ||
    (!marker && hasMeta && db.prepare("SELECT 1 FROM meta WHERE key='initialized'").get())
  )
    high = Math.max(high, live + reserve);
  if (!validFloor(high)) return;
  if (high > sequence) {
    if (!db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='leads'").run(high).changes)
      db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('leads',?)").run(high);
  }
  if (hasMeta)
    db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('lead_id_floor_v2',?)").run(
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
