import type { DB } from './database';

export function installCalendarSchema(db: DB) {
  db.function('calendar_now', () => Date.now());
  // Queue inside the booking transaction. A move first closes the old row, then
  // replaces its pending delete only if the same person still owns the event.
  db.exec(`
 CREATE TABLE IF NOT EXISTS calendar_config (
   id INTEGER PRIMARY KEY CHECK(id=1), provider TEXT NOT NULL, credentials TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS calendar_states (
   session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
   state_hash TEXT UNIQUE NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS calendar_connections (
   account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
   tokens TEXT, expires INTEGER NOT NULL, generation TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS calendar_outbox (
   project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
   root_id INTEGER NOT NULL, call_id INTEGER NOT NULL, 
   account_id INTEGER NOT NULL REFERENCES calendar_connections(account_id) ON DELETE CASCADE,
   event_id TEXT, version INTEGER NOT NULL DEFAULT 1,
   queued INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
   failed INTEGER NOT NULL DEFAULT 0, lease INTEGER NOT NULL DEFAULT 0,
   PRIMARY KEY(project_id,lead_id,root_id,account_id)
 );
 CREATE INDEX IF NOT EXISTS calendar_due ON calendar_outbox(due) WHERE due IS NOT NULL;
 DROP TRIGGER IF EXISTS calendar_book;
 CREATE TRIGGER calendar_book AFTER INSERT ON sales_calls
 WHEN NEW.status='SCHEDULED' AND (
   EXISTS(SELECT 1 FROM calendar_connections WHERE account_id=NEW.caller_id AND tokens IS NOT NULL)
   OR (
     NEW.replaces_call_id IS NOT NULL
     AND EXISTS(
       SELECT 1 FROM calendar_outbox
       WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND account_id=NEW.caller_id
         AND (
           call_id=NEW.replaces_call_id
           OR root_id=(
             WITH RECURSIVE chain(id,parent) AS (
               SELECT NEW.id,NEW.replaces_call_id UNION
               SELECT c.id,c.replaces_call_id FROM sales_calls c JOIN chain ON chain.parent=c.id
               WHERE c.project_id=NEW.project_id AND c.lead_id=NEW.lead_id
             ) SELECT min(id) FROM chain
           )
         )
     )
   )
 )
 BEGIN
   INSERT INTO calendar_outbox(project_id,lead_id,root_id,call_id,account_id,queued,due)
   VALUES(NEW.project_id,NEW.lead_id,(
     WITH RECURSIVE chain(id,parent) AS (
       SELECT NEW.id,NEW.replaces_call_id UNION
       SELECT c.id,c.replaces_call_id FROM sales_calls c JOIN chain ON chain.parent=c.id
       WHERE c.project_id=NEW.project_id AND c.lead_id=NEW.lead_id
     ) SELECT min(id) FROM chain
   ),NEW.id,NEW.caller_id,calendar_now(),0)
   ON CONFLICT(project_id,lead_id,root_id,account_id) DO UPDATE SET
     call_id=NEW.id,version=version+1,queued=excluded.queued,due=0,attempts=0,failed=0;
 END;
 CREATE TRIGGER IF NOT EXISTS calendar_cancel AFTER UPDATE OF status ON sales_calls
 WHEN OLD.status='SCHEDULED' AND NEW.status IN ('CANCELLED','MOVED')
 BEGIN
   UPDATE calendar_outbox SET version=version+1,queued=calendar_now(),due=0,attempts=0,failed=0
   WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND call_id=NEW.id AND account_id=NEW.caller_id;
 END;
 CREATE TRIGGER IF NOT EXISTS calendar_remove AFTER UPDATE OF active,removed_at ON accounts 
 WHEN NEW.active=0 OR NEW.removed_at IS NOT NULL BEGIN
   DELETE FROM calendar_connections WHERE account_id=NEW.id;
 END;`);
}
