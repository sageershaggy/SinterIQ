import type { DB } from './database';
import { installDataAuditSchema } from './data-audit-schema';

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

// An earlier generation for the same sender says nothing about a legacy draft's contents.
export const untouchedMachineDraft = 'machine_written=1';

// The source named by an answer can have been replaced before the check. Use the
// actual pages recorded by validateProof, including a person's accepted redirects.
const supportingPages = `SELECT json_extract(value,'$.source_id') FROM json_each(evidence_json)
  UNION ALL SELECT value FROM json_each(dna_page_ids_json)`;
const oldestPage = `(SELECT s.fetched_at FROM dna_sources s
  WHERE s.project_id=company_checks.project_id AND s.lead_id=company_checks.lead_id
    AND s.id IN (${supportingPages}) ORDER BY julianday(s.fetched_at) LIMIT 1)`;

function migrateWebsiteProof(db: DB) {
  db.transaction(() => {
    const first = !db.prepare("SELECT 1 FROM meta WHERE key='website_publication_v1'").get();
    if (!first && db.prepare(`SELECT count(*) FROM meta
      WHERE key IN ('website_publication_v2','website_publication_v3','website_publication_v4')`).pluck().get() === 3) return;
    // Quarantine before any read. The old confirmed-address queue watches source_url
    // but not not_seen_at. Reuse it to check originals a company at a time.
    // Reparse saved HTML with the current visibility rules. Retry earlier
    // quarantine misses (empty marker), never a dated negative observation.
    db.exec(`
      INSERT OR IGNORE INTO meta(key,value) SELECT 'website_publication_v1',coalesce(max(id),0) FROM dna_sources;
      INSERT OR REPLACE INTO meta(key,value) SELECT 'website_publication_v2',coalesce(max(id),0) FROM dna_sources;
      INSERT OR REPLACE INTO meta(key,value) VALUES ('website_publication_v3','queued');
      INSERT OR REPLACE INTO meta(key,value) VALUES ('website_publication_v4','queued');
      DROP TRIGGER IF EXISTS company_last_address_missing;
      DROP TRIGGER IF EXISTS company_address_missing;
      UPDATE lead_website_emails SET publication_pending=1,not_seen_at='',last_seen_at=NULL,
        source_url=source_url WHERE not_seen_at IS NULL OR not_seen_at='';
      UPDATE company_checks SET voided_at=${stamp},void_reason='Check the website evidence again.'
        WHERE result='checked' AND voided_at IS NULL AND (method='reader' OR dna_run_id IS NOT NULL);
    `);
    if (first) db.exec(`
      UPDATE company_checks SET oldest_page_at=${oldestPage}
      WHERE method='person' AND result='checked' AND voided_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each(evidence_json) WHERE json_extract(value,'$.source_id') IS NOT NULL);
    `);
  }).immediate();
}

function restoreRollback(db: DB) {
  if (!db.prepare("SELECT 1 FROM meta WHERE key='company_rollback'").get()) return;
  db.transaction(() => {
    // These tables normally follow company checks. Recreate them before restoring private rows.
    installDataAuditSchema(db);
    db.exec(`
      DROP TRIGGER rollback_withdrawn;
      DROP TRIGGER IF EXISTS rollback_withdrawn_update;
      DROP TRIGGER rollback_contacts_erased;
      DROP TRIGGER rollback_company_deleted;
      DROP TRIGGER IF EXISTS rollback_page_written;
      DROP TRIGGER IF EXISTS rollback_page_added;
      DROP TRIGGER IF EXISTS rollback_address_written;
      DROP TRIGGER IF EXISTS rollback_address_added;
      UPDATE meta SET value=(SELECT coalesce(max(id),0) FROM dna_sources) WHERE key='website_publication_v1';
      UPDATE audit_control SET (project_id,at_once) = (
        SELECT json_extract(value,'$.project_id'),json_extract(value,'$.at_once')
        FROM meta WHERE key='company_rollback:audit_control'
      ) WHERE id=1 AND EXISTS (SELECT 1 FROM meta WHERE key='company_rollback:audit_control');
      DELETE FROM meta WHERE key='company_rollback:audit_control';

      -- Earlier rollback scripts allowed a merge to move an active copy onto a withdrawal.
      DELETE FROM lead_website_emails WHERE id IN (
        SELECT w.id FROM meta m CROSS JOIN json_each(m.value) e CROSS JOIN lead_website_emails w
        WHERE m.key GLOB 'company_rollback:lead_website_emails:*'
          AND w.project_id=json_extract(e.value,'$.project_id') AND w.lead_id=json_extract(e.value,'$.lead_id')
          AND lower(trim(w.email))=lower(trim(json_extract(e.value,'$.email'))));
    `);
    // Only the rollback keys are read, through the meta primary key.
    for (const table of [
      'lead_website_emails', 'company_checks', 'address_confirmation_history', 'flow_kits',
      'audit_queue', 'audit_journal', 'audit_changes', 'audit_readings', 'email_test_sends',
    ]) {
      const fields = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table) as string[];
      if (fields.some(name => !/^[a-z_]+$/.test(name))) throw new Error('Unexpected rollback column.');
      db.exec(`INSERT INTO ${table}
        SELECT ${fields.map(name => `json_extract(e.value,'$.${name}')`).join(',')}
        FROM meta m CROSS JOIN json_each(m.value) e WHERE m.key GLOB 'company_rollback:${table}:*';
        DELETE FROM meta WHERE key GLOB 'company_rollback:${table}:*';`);
    }
    // The old indexer may have consumed the queue without checking publication.
    // Include both rollback writes and pending sightings restored from meta.
    db.exec(`
      DELETE FROM confirmed_address_leads WHERE (project_id,lead_id) IN (
        SELECT project_id,lead_id FROM lead_website_emails WHERE publication_pending=1);
      INSERT OR IGNORE INTO confirmed_address_queue(project_id,lead_id)
        SELECT DISTINCT project_id,lead_id FROM lead_website_emails WHERE publication_pending=1;
      DELETE FROM meta WHERE key='company_rollback';
    `);
  }).immediate();
}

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
      checked_by INTEGER, checked_at TEXT NOT NULL, voided_at TEXT, void_reason TEXT,
      oldest_page_at TEXT, dna_page_ids_json TEXT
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
  if (!db.prepare("SELECT 1 FROM pragma_table_info('company_checks') WHERE name='oldest_page_at'").get())
    db.exec('ALTER TABLE company_checks ADD COLUMN oldest_page_at TEXT');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('company_checks') WHERE name='dna_page_ids_json'").get())
    db.exec(`
      DROP TRIGGER IF EXISTS company_page_removed;
      DROP TRIGGER IF EXISTS company_page_changed;
      DROP TRIGGER IF EXISTS company_identity_changed;
      ALTER TABLE company_checks ADD COLUMN dna_page_ids_json TEXT;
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
  restoreRollback(db);
  migrateWebsiteProof(db);

  // The answer may still name a previous copy of the page. Invalidate the check
  // against the pages where its quotes were actually found.
  const retirePage = `
    UPDATE company_checks SET voided_at=${stamp},void_reason='Check the website evidence again.'
      WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id AND voided_at IS NULL
        AND id=(SELECT id FROM company_checks WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id
          ORDER BY id DESC LIMIT 1)
        AND (EXISTS (SELECT 1 FROM json_each(evidence_json) WHERE json_extract(value,'$.source_id')=OLD.id)
          OR EXISTS (SELECT 1 FROM json_each(dna_page_ids_json) WHERE value=OLD.id));`;
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS company_page_revalidated AFTER UPDATE OF fetched_at ON dna_sources
      WHEN NEW.kind='website' AND NEW.superseded_at IS NULL AND NEW.fetched_at IS NOT OLD.fetched_at
      BEGIN
        UPDATE company_checks SET oldest_page_at=${oldestPage}
        WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND voided_at IS NULL AND result='checked'
          AND id=(SELECT id FROM company_checks WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id
            ORDER BY id DESC LIMIT 1)
          AND NEW.id IN (${supportingPages});
      END;
    CREATE TRIGGER IF NOT EXISTS company_page_removed AFTER DELETE ON dna_sources
      WHEN OLD.kind='website' AND OLD.superseded_at IS NULL BEGIN ${retirePage} END;
    CREATE TRIGGER IF NOT EXISTS company_page_changed AFTER UPDATE OF kind,url,text,superseded_at,http_status,accepted_for_host ON dna_sources
      WHEN OLD.kind='website' AND OLD.superseded_at IS NULL AND
        (NEW.kind IS NOT OLD.kind OR NEW.url IS NOT OLD.url OR NEW.text IS NOT OLD.text
          OR NEW.superseded_at IS NOT NULL OR NEW.http_status NOT BETWEEN 200 AND 299
          OR (OLD.accepted_for_host<>'' AND NEW.accepted_for_host IS NOT OLD.accepted_for_host))
      BEGIN ${retirePage} END;

    CREATE TRIGGER IF NOT EXISTS company_contacts_erased AFTER UPDATE OF contacts_erased_at ON leads
    WHEN NEW.contacts_erased_at IS NOT NULL
    BEGIN
      UPDATE company_checks SET recipients_json='[]',evidence_json='[]',dna_page_ids_json='[]',reason='',
        voided_at=coalesce(voided_at,${stamp}),void_reason='Contacts were erased.' WHERE ${company};
      DELETE FROM address_confirmation_history WHERE ${company};
    END;

    -- The first-email worker records the source in the transaction that inserts its draft.
    CREATE TRIGGER IF NOT EXISTS company_first_draft AFTER UPDATE OF text_hash ON first_email_jobs
    WHEN NEW.state='READY' AND NEW.text_hash<>''
    BEGIN
      UPDATE email_drafts SET machine_written=1
        WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND account_id=NEW.account_id
          AND revision=1 AND machine_written IS NULL AND ai_unapproved=1;
    END;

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
    WHEN NEW.not_seen_at IS NOT NULL AND (OLD.not_seen_at IS NULL OR OLD.publication_pending=1)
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
