import type { DB } from './database';

export function installSlackSchema(db: DB) {
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('alert_deliveries') WHERE name='slack_status'")
      .get()
  )
    db.exec("ALTER TABLE alert_deliveries ADD COLUMN slack_status TEXT NOT NULL DEFAULT 'SKIPPED'");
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
 END;`);
}
