import type { DB } from './database';
import { maxAuditCompanies } from '../shared/data-audit';

// Reuse the installed definition so columns added by later migrations keep their
// order and defaults. Triggers on other tables refer to audit_control by name,
// so restore it directly instead of renaming it while those triggers are live.
function widenAuditControl(db: DB) {
  const sql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='audit_control'")
    .pluck()
    .get() as string;
  const oldLimit = /at_once\s+BETWEEN\s+1\s+AND\s+4\b/i;
  if (!oldLimit.test(sql)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TEMP TABLE audit_control_copy AS SELECT * FROM audit_control;
      DROP TABLE audit_control;
      ${sql.replace(oldLimit, `at_once BETWEEN 1 AND ${maxAuditCompanies}`)};
      INSERT INTO audit_control SELECT * FROM temp.audit_control_copy;
      DROP TABLE temp.audit_control_copy;
    `);
  }).immediate();
}

export function installDataAuditSchema(db: DB) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS audit_control(
   id INTEGER PRIMARY KEY CHECK(id=1), running INTEGER NOT NULL DEFAULT 0,
   at_once INTEGER NOT NULL DEFAULT 2 CHECK(at_once BETWEEN 1 AND ${maxAuditCompanies}),
   owner TEXT NOT NULL DEFAULT '', expires INTEGER NOT NULL DEFAULT 0,
   cursor INTEGER NOT NULL DEFAULT 0, ceiling INTEGER NOT NULL DEFAULT 0,
   started INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', waiting TEXT NOT NULL DEFAULT ''
 );
 INSERT OR IGNORE INTO audit_control(id) VALUES(1);
 CREATE TABLE IF NOT EXISTS audit_queue(
   project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
   priority INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
   attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '',
   updated_at INTEGER NOT NULL, done_day TEXT, PRIMARY KEY(project_id,lead_id)
 );
 CREATE INDEX IF NOT EXISTS audit_next ON audit_queue(state,priority,lead_id);
 CREATE INDEX IF NOT EXISTS audit_project_next ON audit_queue(project_id,priority,lead_id) WHERE state='queued';
 CREATE INDEX IF NOT EXISTS audit_project_progress ON audit_queue(project_id,state,priority);
 CREATE INDEX IF NOT EXISTS audit_queue_repair ON audit_queue(project_id,lead_id) WHERE state IN ('held','failed') AND last_error<>'';
 CREATE INDEX IF NOT EXISTS audit_day ON audit_queue(done_day);
 CREATE INDEX IF NOT EXISTS audit_pace ON audit_queue(updated_at) WHERE done_day IS NOT NULL;
 CREATE INDEX IF NOT EXISTS audit_lead ON audit_queue(lead_id);
 CREATE INDEX IF NOT EXISTS audit_repair ON company_checks(project_id,lead_id) WHERE result<>'checked' OR voided_at IS NOT NULL;
 CREATE TABLE IF NOT EXISTS audit_journal(
   project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
   check_id INTEGER NOT NULL, undo_json TEXT NOT NULL, version TEXT NOT NULL,
   created_at TEXT NOT NULL, undone_at TEXT, PRIMARY KEY(project_id,lead_id,check_id)
 );
 CREATE INDEX IF NOT EXISTS audit_undo_lead ON audit_journal(lead_id);
 -- Source numbers refer to the crawl. Untrusted sites never become saved DNA pages.
 -- A failed evidence transaction has no check to attach to.
 CREATE TABLE IF NOT EXISTS audit_readings(
   project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
   check_id INTEGER, model TEXT NOT NULL,
   site_v TEXT NOT NULL, site_src INTEGER NOT NULL, site_quote TEXT NOT NULL,
   country_v TEXT NOT NULL, country_src INTEGER NOT NULL, country_quote TEXT NOT NULL,
   country_actual TEXT NOT NULL, fix_json TEXT NOT NULL,
   emails_ok_count INTEGER NOT NULL, emails_bad_count INTEGER NOT NULL,
   why TEXT NOT NULL, created_at TEXT NOT NULL,
   UNIQUE(project_id,lead_id,check_id,model)
 );
 CREATE INDEX IF NOT EXISTS audit_readings_lead ON audit_readings(lead_id);
 CREATE TRIGGER IF NOT EXISTS audit_readings_erased AFTER UPDATE OF contacts_erased_at ON leads
 WHEN NEW.contacts_erased_at IS NOT NULL BEGIN
   DELETE FROM audit_readings WHERE project_id=NEW.project_id AND lead_id=NEW.id;
 END;
 CREATE TRIGGER IF NOT EXISTS audit_journal_erased AFTER UPDATE OF contacts_erased_at ON leads
 WHEN NEW.contacts_erased_at IS NOT NULL BEGIN
   UPDATE audit_journal SET undo_json='{}',version='' WHERE project_id=NEW.project_id AND lead_id=NEW.id;
 END;
 `);
  widenAuditControl(db);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('audit_control') WHERE name='project_id'").get())
    db.exec('ALTER TABLE audit_control ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('audit_control') WHERE name='config'").get())
    db.exec("ALTER TABLE audit_control ADD COLUMN config TEXT NOT NULL DEFAULT '{}'");
  if (
    !db.prepare("SELECT 1 FROM pragma_table_info('audit_queue') WHERE name='prior_check_id'").get()
  )
    db.exec('ALTER TABLE audit_queue ADD COLUMN prior_check_id INTEGER');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('audit_queue') WHERE name='repair_key'").get())
    db.exec('ALTER TABLE audit_queue ADD COLUMN repair_key TEXT');
  // Readable during a reader outage. Keep no page content until both readers can run.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('audit_queue') WHERE name='needs_reader'").get())
    db.exec('ALTER TABLE audit_queue ADD COLUMN needs_reader INTEGER DEFAULT 0');
  db.exec(`
    CREATE INDEX IF NOT EXISTS audit_website_next ON audit_queue(project_id,priority,lead_id)
      WHERE state='queued' AND needs_reader IS NOT 1;
    CREATE TRIGGER IF NOT EXISTS audit_website_changed AFTER UPDATE OF website ON leads
      WHEN OLD.website IS NOT NEW.website BEGIN
        UPDATE audit_queue SET needs_reader=0
          WHERE project_id=NEW.project_id AND lead_id=NEW.id AND needs_reader=1;
      END;
  `);
  // Rollback snapshots from older versions restore missing fields as NULL.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('audit_queue') WHERE name='retry_at'").get())
    db.exec('ALTER TABLE audit_queue ADD COLUMN retry_at INTEGER');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('audit_queue') WHERE name='retry_until'").get())
    db.exec('ALTER TABLE audit_queue ADD COLUMN retry_until INTEGER');
  if (
    !db.prepare("SELECT 1 FROM pragma_table_info('audit_control') WHERE name='repair_cursor'").get()
  )
    db.exec('ALTER TABLE audit_control ADD COLUMN repair_cursor INTEGER DEFAULT 0');

  // Coalesce notifications in the writer's transaction. The runner checks the final
  // committed verdict, including when the audit itself retired a page or wrote DNA.
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_changes(
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      PRIMARY KEY(project_id,lead_id)
    );
    CREATE INDEX IF NOT EXISTS audit_changes_lead ON audit_changes(lead_id);
  `);
  for (const [name, event, id, condition] of [
    [
      'void',
      'UPDATE OF voided_at ON company_checks',
      'lead_id',
      'NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL',
    ],
    ['dna', 'INSERT ON dna_runs', 'lead_id', '1'],
    [
      'identity',
      'UPDATE OF identity_changed_at ON leads',
      'id',
      'NEW.identity_changed_at IS NOT NULL',
    ],
    ['edit', 'INSERT ON lead_field_history', 'lead_id', "NEW.origin='person'"],
    [
      'country',
      'UPDATE OF country_checked_at ON leads',
      'id',
      'NEW.country_checked_at IS NOT NULL',
    ],
    ['address', 'INSERT ON address_confirmations', 'lead_id', '1'],
  ]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS audit_change_${name} AFTER ${event}
      WHEN ${condition} AND NEW.project_id=(SELECT project_id FROM audit_control WHERE id=1)
      BEGIN
        INSERT INTO audit_changes(project_id,lead_id)
          SELECT NEW.project_id,NEW.${id} WHERE EXISTS (
            SELECT 1 FROM company_checks WHERE project_id=NEW.project_id AND lead_id=NEW.${id}
              AND (result<>'checked' OR voided_at IS NOT NULL))
          ON CONFLICT DO NOTHING;
      END`);
  }
}
