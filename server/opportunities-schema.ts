import type { DB } from './database';

// The legacy Sales form and call results still save one set of signed terms. Bind
// that record to one opportunity, even if more deals are later added or merged.
const candidates = `
 FROM leads l
 LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
 LEFT JOIN deals d ON d.project_id=l.project_id AND d.lead_id=l.id
 LEFT JOIN lead_status_events e ON e.project_id=l.project_id AND e.lead_id=l.id AND e.id=(
   SELECT max(s.id) FROM lead_status_events s WHERE s.project_id=l.project_id AND s.lead_id=l.id)
 WHERE (d.id IS NOT NULL OR h.expected_value IS NOT NULL OR h.expected_currency IS NOT NULL
   OR h.expected_close_date IS NOT NULL OR h.confidence IS NOT NULL OR h.close_date_pushes>0)
 AND NOT EXISTS(SELECT 1 FROM opportunities o WHERE o.project_id=l.project_id AND o.lead_id=l.id)`;

export function migrateOpportunities(db: DB) {
  return db
    .transaction(() => {
      const count = db
        .prepare('SELECT count(*)' + candidates)
        .pluck()
        .get() as number;
      console.info('Opportunities migration dry run: %d companies', count);
      if (!count) return 0;
      const result = db
        .prepare(
          `INSERT INTO opportunities
 (project_id,lead_id,name,stage,expected_value,expected_currency,expected_close_date,confidence,
 close_date_pushes,sales_next_step,owner_id,created_at,updated_at,legacy_deal_id,
 plan,monthly_value,currency,setup_fee,minimum_term_months,lost_reason,reason_code,competitor_name,closed_at)
 SELECT l.project_id,l.id,coalesce(nullif(trim(d.plan),''),'First deal'),
 CASE WHEN e.to_status IN ('WON','LOST') THEN e.to_status
      WHEN e.id IS NULL THEN coalesce(d.outcome,'OPEN') ELSE 'OPEN' END,
 coalesce(h.expected_value,d.monthly_value),coalesce(h.expected_currency,d.currency),
 h.expected_close_date,h.confidence,coalesce(h.close_date_pushes,0),l.sales_next_step,h.owner_id,
 coalesce(h.given_at,d.created_at),max(coalesce(h.updated_at,h.given_at,''),coalesce(d.updated_at,''),coalesce(l.sales_next_step_at,'')),
 d.id,coalesce(d.plan,''),d.monthly_value,coalesce(d.currency,h.expected_currency,'USD'),
 d.setup_fee,d.minimum_term_months,coalesce(d.lost_reason,''),d.reason_code,coalesce(d.competitor_name,''),
 CASE WHEN e.to_status IN ('WON','LOST') THEN e.created_at WHEN e.id IS NULL THEN d.created_at END
 ${candidates}`,
        )
        .run();
      db.exec(`UPDATE deal_field_history AS f SET deal_id=(
 SELECT min(o.id) FROM opportunities o WHERE o.project_id=f.project_id AND o.lead_id=f.lead_id)
 WHERE f.deal_id IS NULL AND EXISTS (SELECT 1 FROM opportunities o
 WHERE o.project_id=f.project_id AND o.lead_id=f.lead_id)`);
      return result.changes;
    })
    .immediate();
}

const reopenFields = `stage='OPEN',closed_at=NULL,reason_code=NULL,lost_reason='',competitor_name='',
 plan='',monthly_value=NULL,setup_fee=NULL,minimum_term_months=NULL`;

// A migrated forecast can inherit a company closure without a signed deal.
// Match the exact closing event and a subsequent reopen. Independent closes
// have their own reason and must survive changes to the company stage.
function reconcileReopened(db: DB) {
  if (db.prepare("SELECT 1 FROM meta WHERE key='opportunities_reopen_v1'").get()) return;
  db.exec(`
    UPDATE opportunities AS o SET ${reopenFields},
      updated_at=coalesce(strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds'),updated_at)
    WHERE (stage='OPEN' AND (closed_at IS NOT NULL OR reason_code IS NOT NULL
      OR lost_reason<>'' OR competitor_name<>'' OR plan<>'' OR monthly_value IS NOT NULL
      OR setup_fee IS NOT NULL OR minimum_term_months IS NOT NULL))
    OR (stage IN ('WON','LOST') AND reason_code IS NULL AND legacy_deal_id IS NULL
      AND EXISTS (
        SELECT 1 FROM lead_status_events c
        WHERE c.project_id=o.project_id AND c.lead_id=o.lead_id AND c.to_status=o.stage
        AND c.created_at=o.closed_at AND EXISTS (
          SELECT 1 FROM lead_status_events r
          WHERE r.project_id=c.project_id AND r.lead_id=c.lead_id AND r.id>c.id
            AND r.from_status=c.to_status AND r.to_status NOT IN ('WON','LOST'))
        AND NOT EXISTS (
          SELECT 1 FROM lead_status_events n
          WHERE n.project_id=c.project_id AND n.lead_id=c.lead_id AND n.id>c.id
            AND n.to_status IN ('WON','LOST'))));
    INSERT INTO meta(key,value) VALUES('opportunities_reopen_v1','1');
  `);
}

export function installOpportunitiesSchema(db: DB) {
  db.transaction(() => {
    db.exec(`
 CREATE TABLE IF NOT EXISTS opportunities (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK(length(trim(name))>0),
 stage TEXT NOT NULL DEFAULT 'OPEN' CHECK(stage IN ('OPEN','WON','LOST')),
 expected_value INTEGER, expected_currency TEXT, expected_close_date TEXT,
 confidence TEXT CHECK(confidence IN ('likely','possible','long_shot')),
 close_date_pushes INTEGER NOT NULL DEFAULT 0,
 sales_next_step TEXT NOT NULL DEFAULT '',
 owner_id INTEGER REFERENCES accounts(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 legacy_deal_id INTEGER UNIQUE REFERENCES deals(id) ON DELETE SET NULL,
 plan TEXT NOT NULL DEFAULT '', monthly_value INTEGER, currency TEXT NOT NULL DEFAULT 'USD',
 setup_fee INTEGER, minimum_term_months INTEGER, lost_reason TEXT NOT NULL DEFAULT '',
 reason_code TEXT, competitor_name TEXT NOT NULL DEFAULT '', closed_at TEXT
 );
 CREATE INDEX IF NOT EXISTS opportunity_company ON opportunities(project_id,lead_id,id);
 CREATE INDEX IF NOT EXISTS opportunity_outcomes ON opportunities(project_id,stage,closed_at);
 `);
    if (
      !db
        .prepare("SELECT 1 FROM pragma_table_info('deal_field_history') WHERE name='deal_id'")
        .get()
    ) {
      db.exec(
        'ALTER TABLE deal_field_history ADD COLUMN deal_id INTEGER REFERENCES opportunities(id) ON DELETE CASCADE',
      );
    }
    db.exec(
      'CREATE INDEX IF NOT EXISTS deal_history_opportunity ON deal_field_history(project_id,lead_id,deal_id,id)',
    );
    if (!db.prepare("SELECT 1 FROM meta WHERE key='opportunities_v1'").get()) {
      migrateOpportunities(db);
      db.exec("INSERT INTO meta(key,value) VALUES('opportunities_v1','1')");
    }
    reconcileReopened(db);
    // Legacy routes write terms before appending the stage event. An edit of
    // the same outcome must retain the original close time.
    db.exec(`
 DROP TRIGGER IF EXISTS opportunity_on_deal_insert;
 CREATE TRIGGER opportunity_on_deal_insert AFTER INSERT ON deals BEGIN
 SELECT RAISE(ABORT,'Cannot close an ambiguous or closed opportunity')
 WHERE (SELECT count(*) FROM opportunities WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id)>1
 OR EXISTS (SELECT 1 FROM opportunities WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND stage<>'OPEN');
 INSERT INTO opportunities(project_id,lead_id,name,owner_id,sales_next_step,created_at,updated_at,expected_value,expected_currency)
 SELECT l.project_id,l.id,coalesce(nullif(trim(NEW.plan),''),'First deal'),h.owner_id,l.sales_next_step,
 NEW.created_at,NEW.updated_at,NEW.monthly_value,NEW.currency
 FROM leads l LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
 WHERE l.project_id=NEW.project_id AND l.id=NEW.lead_id AND NOT EXISTS(
 SELECT 1 FROM opportunities WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id);
 UPDATE opportunities SET legacy_deal_id=NEW.id, stage=NEW.outcome,plan=NEW.plan,
 monthly_value=NEW.monthly_value,currency=NEW.currency,setup_fee=NEW.setup_fee,
 minimum_term_months=NEW.minimum_term_months,lost_reason=NEW.lost_reason,reason_code=NEW.reason_code,
 competitor_name=NEW.competitor_name,updated_at=NEW.updated_at,
 closed_at=coalesce((SELECT created_at FROM lead_status_events
 WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND to_status=NEW.outcome
 AND id=(SELECT max(id) FROM lead_status_events WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id)),NEW.updated_at)
 WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND id=(
 SELECT min(id) FROM opportunities WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id);
 END;
 DROP TRIGGER IF EXISTS opportunity_on_deal_edit;
 CREATE TRIGGER opportunity_on_deal_edit AFTER UPDATE OF outcome ON deals BEGIN
 UPDATE opportunities SET stage=NEW.outcome,plan=NEW.plan,monthly_value=NEW.monthly_value,
 currency=NEW.currency,setup_fee=NEW.setup_fee,minimum_term_months=NEW.minimum_term_months,
 lost_reason=NEW.lost_reason,reason_code=NEW.reason_code,competitor_name=NEW.competitor_name,
 updated_at=NEW.updated_at,closed_at=coalesce(closed_at,NEW.updated_at)
 WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND legacy_deal_id=NEW.id;
 END;
 DROP TRIGGER IF EXISTS opportunity_reopen;
 CREATE TRIGGER opportunity_reopen AFTER INSERT ON lead_status_events
 WHEN NEW.from_status IN ('WON','LOST') AND NEW.to_status NOT IN ('WON','LOST')
 BEGIN
 UPDATE opportunities SET ${reopenFields},
 updated_at=CASE WHEN NEW.created_at>updated_at THEN NEW.created_at
 ELSE strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds') END
 WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND stage=NEW.from_status
 AND (SELECT count(*) FROM opportunities WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id)=1
 -- A migrated hand-off without signed terms inherited its close time from the company.
 -- Independently closed opportunities always have their own reason.
 AND (legacy_deal_id IS NOT NULL OR (reason_code IS NULL AND closed_at=(
   SELECT created_at FROM lead_status_events
   WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND id<NEW.id AND to_status=NEW.from_status
   ORDER BY id DESC LIMIT 1)));
 END;
 DROP TRIGGER IF EXISTS opportunity_owner;
 CREATE TRIGGER opportunity_owner AFTER UPDATE OF owner_id ON sales_handoffs
 WHEN OLD.owner_id IS NOT NEW.owner_id BEGIN
 UPDATE opportunities SET owner_id=NEW.owner_id,
 updated_at=CASE WHEN NEW.updated_at>updated_at THEN NEW.updated_at
 ELSE strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds') END
 WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND owner_id IS OLD.owner_id AND stage='OPEN';
 END;
 CREATE TRIGGER IF NOT EXISTS opportunity_move AFTER UPDATE OF lead_id ON opportunities BEGIN
 UPDATE deal_field_history SET lead_id=NEW.lead_id
 WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id AND deal_id=OLD.id;
 END;
 `);
  }).immediate();
}
