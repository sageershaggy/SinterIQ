import type { DB } from './database';

// Built-in SQLite functions only. An old client or a maintenance script can also edit a lead.
// Collapse runs of whitespace without treating "A B" and "AB" as the same name.
export function normalizedName(column: string) {
  const spaced = `replace(replace(replace(${column},char(9),' '),char(10),' '),char(13),' ')`;
  return `lower(replace(replace(replace(trim(${spaced}),' ',' '||char(1)),char(1)||' ',''),char(1),''))`;
}

const stamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const company = 'project_id=NEW.project_id AND lead_id=NEW.id';
// The pages belong to the website. A corrected name or country is judged on the same pages.
const newSite = '(NEW.website IS NOT OLD.website OR NEW.website_key IS NOT OLD.website_key)';

// First-email drafts are inserted by a separate worker. A revision-one generated
// draft can be identified on databases that predate the explicit autosave marker.
export const untouchedMachineDraft = `(machine_written=1 OR
  (machine_written IS NULL AND revision=1 AND (ai_unapproved=1 OR ai_approved_at IS NOT NULL)
    AND EXISTS (SELECT 1 FROM email_ai_origins o WHERE o.project_id=email_drafts.project_id
      AND o.lead_id=email_drafts.lead_id AND o.account_id=email_drafts.account_id
      AND o.source IN ('first-email','batch'))))`;

export function installCompanyChecks(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      result TEXT NOT NULL CHECK(result IN ('checked','failed','unclear')),
      name TEXT NOT NULL, website_key TEXT NOT NULL, country TEXT NOT NULL,
      dna_run_id INTEGER, recipients_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
      reason TEXT NOT NULL, method TEXT NOT NULL CHECK(method IN ('reader','person')),
      checked_by INTEGER, checked_at TEXT NOT NULL, voided_at TEXT, void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS company_checks_latest ON company_checks(project_id,lead_id,id DESC);
    CREATE INDEX IF NOT EXISTS company_checks_lead ON company_checks(lead_id);
    CREATE TABLE IF NOT EXISTS address_confirmation_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      email TEXT NOT NULL, confirmed_at TEXT NOT NULL, confirmed_by INTEGER NOT NULL,
      note TEXT NOT NULL, voided_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS confirmation_history_lead ON address_confirmation_history(lead_id,project_id);
    CREATE INDEX IF NOT EXISTS confirmation_history_project ON address_confirmation_history(project_id,lead_id);
  `);
  if (
    !db.prepare("SELECT 1 FROM pragma_table_info('leads') WHERE name='identity_changed_at'").get()
  )
    db.exec('ALTER TABLE leads ADD COLUMN identity_changed_at TEXT');
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('email_ai_origins') WHERE name='content_hash'")
      .get()
  )
    db.exec('ALTER TABLE email_ai_origins ADD COLUMN content_hash TEXT');
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('email_drafts') WHERE name='machine_written'")
      .get()
  )
    db.exec('ALTER TABLE email_drafts ADD COLUMN machine_written INTEGER');

  // Invalidate the current reading when one of the cited pages is retired. Only that
  // company's latest check and its indexed DNA answers can be relevant.
  const retirePage = `
    UPDATE company_checks SET voided_at=${stamp},void_reason='Check the website evidence again.'
      WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id AND voided_at IS NULL
        AND id=(SELECT id FROM company_checks WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id
          ORDER BY id DESC LIMIT 1)
        AND (EXISTS (SELECT 1 FROM json_each(evidence_json) WHERE json_extract(value,'$.source_id')=OLD.id)
          OR EXISTS (SELECT 1 FROM dna_answers a JOIN json_each(a.evidence_json) e
            WHERE a.run_id=company_checks.dna_run_id AND a.found=1 AND json_extract(e.value,'$.source_id')=OLD.id));`;
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS company_page_removed AFTER DELETE ON dna_sources
      WHEN OLD.kind='website' AND OLD.superseded_at IS NULL BEGIN ${retirePage} END;
    CREATE TRIGGER IF NOT EXISTS company_page_changed AFTER UPDATE OF kind,url,text,superseded_at,http_status ON dna_sources
      WHEN OLD.kind='website' AND OLD.superseded_at IS NULL AND
        (NEW.kind IS NOT OLD.kind OR NEW.url IS NOT OLD.url OR NEW.text IS NOT OLD.text
          OR NEW.superseded_at IS NOT NULL OR NEW.http_status NOT BETWEEN 200 AND 299)
      BEGIN ${retirePage} END;

    CREATE TRIGGER IF NOT EXISTS company_identity_changed
    AFTER UPDATE OF name,website,website_key,country ON leads
    WHEN ${normalizedName('NEW.name')} <> ${normalizedName('OLD.name')}
      OR NEW.website IS NOT OLD.website OR NEW.website_key IS NOT OLD.website_key
      OR NEW.country IS NOT OLD.country
    BEGIN
      UPDATE company_checks SET voided_at=${stamp},void_reason='Company details changed.'
        WHERE ${company} AND voided_at IS NULL;
      UPDATE leads SET identity_changed_at=${stamp},country_checked_at=NULL,country_checked_by=NULL,market_score_exception=0,
        qualified_revision=NULL,reviewed=0 WHERE project_id=NEW.project_id AND id=NEW.id;
      INSERT INTO address_confirmation_history(project_id,lead_id,email,confirmed_at,confirmed_by,note,voided_at)
        SELECT project_id,lead_id,email,confirmed_at,confirmed_by,note,${stamp}
        FROM address_confirmations WHERE ${company};
      DELETE FROM address_confirmations WHERE ${company};
      UPDATE lead_website_emails SET last_seen_at=NULL WHERE ${company} AND ${newSite};
      UPDATE dna_sources SET superseded_at=${stamp} WHERE ${company} AND ${newSite} AND kind='website' AND superseded_at IS NULL;
      UPDATE scheduled_emails SET delivery_approval=NULL,approval_hash=NULL,ai_approved_at=NULL,
        ai_approved_by_id=NULL,revision=revision+1
        WHERE ${company} AND status IN ('SCHEDULED','BLOCKED','SENDING');
      UPDATE funnel_enrollments SET delivery_approval=NULL,approved_step=NULL,approved_at=NULL,approved_by=NULL,
        status=CASE WHEN status='QUEUED' AND delivery_approval IS NOT NULL THEN 'BLOCKED' ELSE status END,
        reason=CASE WHEN status='QUEUED' AND delivery_approval IS NOT NULL THEN 'Company details changed.' ELSE reason END
        WHERE ${company};
      DELETE FROM email_drafts WHERE ${company} AND ${untouchedMachineDraft};
      UPDATE email_drafts SET ai_unapproved=1,ai_approved_at=NULL,approval_hash=NULL,
        machine_written=0,revision=revision+1,updated_at=${stamp} WHERE ${company};
      UPDATE first_email_jobs SET state='NONE',reason='Company details changed.',updated_at=${stamp}
        WHERE ${company} AND state IN ('WAITING','READY');
    END;

    DROP TRIGGER IF EXISTS company_address_missing;
    CREATE TRIGGER IF NOT EXISTS company_last_address_missing AFTER UPDATE OF not_seen_at ON lead_website_emails
    WHEN NEW.not_seen_at IS NOT NULL AND OLD.not_seen_at IS NULL
    BEGIN
      UPDATE company_checks SET voided_at=${stamp},void_reason='The website no longer shows an address.'
        WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND voided_at IS NULL
        AND json_array_length(recipients_json)=1
        AND EXISTS (SELECT 1 FROM json_each(recipients_json) WHERE value=NEW.email)
        AND NOT EXISTS (SELECT 1 FROM address_confirmations WHERE project_id=NEW.project_id
          AND lead_id=NEW.lead_id AND email=NEW.email);
    END;
  `);
}
