import type { DB } from './database';

export function installSlackSchema(db: DB) {
  const cols = new Set(
    (
      db.prepare("SELECT name FROM pragma_table_info('alert_deliveries')").all() as { name: string }[]
    ).map((c) => c.name),
  );
  if (!cols.has('slack_status'))
    db.exec("ALTER TABLE alert_deliveries ADD COLUMN slack_status TEXT NOT NULL DEFAULT 'SKIPPED'");
  if (!cols.has('slack_attempts'))
    db.exec('ALTER TABLE alert_deliveries ADD COLUMN slack_attempts INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('slack_due'))
    db.exec('ALTER TABLE alert_deliveries ADD COLUMN slack_due INTEGER NOT NULL DEFAULT 0');
  db.exec(`
 CREATE TABLE IF NOT EXISTS slack_config(id INTEGER PRIMARY KEY CHECK(id=1), credentials TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS slack_preferences(account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS slack_pending ON alert_deliveries(slack_status) WHERE slack_status='PENDING';
 CREATE TRIGGER IF NOT EXISTS slack_bell AFTER INSERT ON alert_deliveries
 WHEN NEW.bell_status='SENT' AND EXISTS(SELECT 1 FROM slack_preferences WHERE NEW.recipient_key='account:'||account_id)
 BEGIN
  UPDATE alert_deliveries SET slack_status='PENDING' WHERE project_id=NEW.project_id
   AND event=NEW.event AND object_key=NEW.object_key AND recipient_key=NEW.recipient_key;
 END;
 CREATE TRIGGER IF NOT EXISTS slack_remove AFTER UPDATE OF active,email,removed_at ON accounts 
 WHEN NEW.active=0 OR NEW.removed_at IS NOT NULL OR NEW.email IS NOT OLD.email BEGIN
   DELETE FROM slack_preferences WHERE account_id=NEW.id;
 END;
 CREATE TRIGGER IF NOT EXISTS slack_stop AFTER DELETE ON slack_preferences BEGIN
   UPDATE alert_deliveries SET slack_status='SKIPPED' WHERE recipient_key='account:'||OLD.account_id AND slack_status='PENDING';
 END;
 DROP TRIGGER IF EXISTS slack_archive;
 CREATE TRIGGER slack_archive AFTER UPDATE OF archived_at ON projects
 WHEN NEW.archived_at IS NOT NULL BEGIN
   UPDATE alert_deliveries SET slack_status='SKIPPED'
   WHERE project_id=NEW.id AND slack_status='PENDING';
 END;
 DROP TRIGGER IF EXISTS slack_member_remove;
 CREATE TRIGGER slack_member_remove AFTER DELETE ON project_members BEGIN
   UPDATE alert_deliveries SET slack_status='SKIPPED'
   WHERE project_id=OLD.project_id AND recipient_key='account:'||OLD.account_id AND slack_status='PENDING'
     AND NOT EXISTS(SELECT 1 FROM accounts WHERE id=OLD.account_id AND role='admin');
 END;
 DROP TRIGGER IF EXISTS slack_role_change;
 CREATE TRIGGER slack_role_change AFTER UPDATE OF role,password_set ON accounts
 WHEN NEW.role IS NOT OLD.role OR NEW.password_set IS NOT OLD.password_set BEGIN
   UPDATE alert_deliveries SET slack_status='SKIPPED'
   WHERE recipient_key='account:'||NEW.id AND slack_status='PENDING' AND (
     NEW.password_set<>1
     OR (NEW.role<>'admin' AND NOT EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=alert_deliveries.project_id AND m.account_id=NEW.id))
     OR NOT (NEW.role='admin' OR event IN ('call_starting','callback_due') OR (NEW.role='sales' AND event='handoff_waiting'))
   );
 END;`);
}
