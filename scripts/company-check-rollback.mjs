// Stop IMT, then run node scripts/company-check-rollback.mjs <data folder> [--apply].
import Database from 'better-sqlite3';
import { join } from 'node:path';

const repair = "status='RUNNING' AND task='repair'";
const withdrawn = 'not_seen_at IS NOT NULL';

// The old exporter refuses every unknown table. Use its private, indexed meta table
// as the side table, with one key per company and kind of record.
function park(db, table) {
  const fields = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table);
  if (!fields.length || fields.some(name => !/^[a-z_]+$/.test(name))) throw new Error();
  db.exec(`INSERT INTO meta(key,value)
    SELECT 'company_rollback:${table}:'||project_id||':'||lead_id,
      json_group_array(json_object(${fields.map(name => `'${name}',"${name}"`).join(',')}))
    FROM ${table} ${table === 'lead_website_emails' ? 'WHERE ' + withdrawn : ''}
    GROUP BY project_id,lead_id`);
}

function rollback(db, apply) {
  if (db.prepare("SELECT 1 FROM meta WHERE key='company_rollback'").get())
    return { alreadyApplied: true };
  const count = sql => db.prepare('SELECT count(*) FROM ' + sql).pluck().get();
  const report = {
    dryRun: !apply,
    withdrawn: count('lead_website_emails WHERE ' + withdrawn),
    checks: count('company_checks'),
    retired: count('address_confirmation_history'),
    repairs: count('qualification_jobs WHERE ' + repair),
    pending: count(`qualification_job_items i JOIN qualification_jobs j
      ON j.project_id=i.project_id AND j.id=i.job_id
      WHERE j.task='repair' AND j.status='RUNNING' AND i.status='PENDING'`),
  };
  if (!apply) return report;
  const hasTable = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const tables = ['lead_website_emails', 'company_checks', 'address_confirmation_history'];
  const at = new Date().toISOString();
  db.prepare(`UPDATE qualification_job_items AS i SET worker=NULL,claim_id=NULL
    WHERE status='PENDING' AND EXISTS (SELECT 1 FROM qualification_jobs j
      WHERE j.project_id=i.project_id AND j.id=i.job_id AND j.task='repair' AND j.status='RUNNING')`).run();
  db.prepare(`UPDATE qualification_jobs SET status='STOPPED',current_lead_id=NULL,finished_at=?,updated_at=?,
    last_error='Repair stopped for rollback. Restart pending companies after upgrade.'
    WHERE ${repair}`).run(at, at);

  // Stop recording repairs before voiding checks. These triggers also run on legacy writes.
  db.exec(`
    DROP TRIGGER IF EXISTS audit_change_void;
    DROP TRIGGER IF EXISTS audit_change_dna;
    DROP TRIGGER IF EXISTS audit_change_identity;
    DROP TRIGGER IF EXISTS audit_change_edit;
    DROP TRIGGER IF EXISTS audit_change_country;
    DROP TRIGGER IF EXISTS audit_change_address;
    DROP TRIGGER IF EXISTS audit_journal_erased;
    DROP TRIGGER IF EXISTS audit_readings_erased;
  `);
  if (hasTable('audit_control')) {
    // Keep the Manager's choices, never an active lease or an obsolete queue cursor.
    db.exec(`INSERT INTO meta(key,value)
      SELECT 'company_rollback:audit_control',json_object('project_id',project_id,'at_once',at_once)
      FROM audit_control WHERE id=1;
      DROP TABLE audit_control;`);
  }
  for (const table of ['audit_queue', 'audit_journal', 'audit_changes', 'audit_readings', 'email_test_sends']) {
    if (hasTable(table)) tables.push(table);
  }

  // The older release cannot track changes to evidence or edits to generated drafts.
  db.prepare(`UPDATE company_checks SET voided_at=?,void_reason='Check again after rollback.'
    WHERE voided_at IS NULL`).run(at);
  db.exec('UPDATE email_drafts SET machine_written=0 WHERE machine_written=1');
  // Keep kits private while the earlier exporter is active. The app will
  // restore the rows when it upgrades. Require a fresh link after rollback.
  if (hasTable('flow_kits')) {
    db.exec('UPDATE flow_kits SET share_hash=NULL, revision=revision+1');
    tables.push('flow_kits');
  }
  for (const table of tables) park(db, table);
  const remove = tables.map(table =>
    `DELETE FROM meta WHERE key='company_rollback:${table}:'||OLD.project_id||':'||OLD.id;`
  ).join('\n');
  const protectWithdrawal = `WHEN EXISTS (SELECT 1 FROM meta m CROSS JOIN json_each(m.value) e
    WHERE m.key='company_rollback:lead_website_emails:'||NEW.project_id||':'||NEW.lead_id
      AND lower(trim(json_extract(e.value,'$.email')))=lower(trim(NEW.email)))
    BEGIN SELECT RAISE(IGNORE); END;`;
  // The legacy collector rewrites html_gz even when the flattened words
  // match. Neither an earlier MIME type nor its proof subset survives that.
  const unclassify = `WHEN NEW.kind='website' BEGIN
    UPDATE dna_sources SET content_type=NULL,proof_text=NULL
      WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND id=NEW.id
        AND (content_type IS NOT NULL OR proof_text IS NOT NULL);
    UPDATE lead_website_emails SET publication_pending=1,not_seen_at='',last_seen_at=NULL
      WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND not_seen_at IS NULL
        AND replace(source_url,'://www.', '://')=replace(NEW.url,'://www.', '://');
  END;`;
  const unverified = `BEGIN
    UPDATE lead_website_emails SET publication_pending=1,not_seen_at='',last_seen_at=NULL
      WHERE project_id=NEW.project_id AND lead_id=NEW.lead_id AND id=NEW.id;
  END;`;
  db.exec(`
    DROP TRIGGER IF EXISTS company_page_removed;
    DROP TRIGGER IF EXISTS company_page_changed;
    DROP TRIGGER IF EXISTS company_page_revalidated;
    DROP TRIGGER IF EXISTS company_identity_changed;
    DROP TRIGGER IF EXISTS company_contacts_erased;
    DROP TRIGGER IF EXISTS company_first_draft;
    DROP TRIGGER IF EXISTS company_last_address_missing;
    DELETE FROM lead_website_emails WHERE ${withdrawn};
    ${tables.filter(table => table !== 'lead_website_emails').map(table => `DROP TABLE ${table};`).join('\n')}

    CREATE TRIGGER rollback_page_written AFTER UPDATE OF kind,url,text,html_gz,fetched_at
      ON dna_sources ${unclassify}
    CREATE TRIGGER rollback_page_added AFTER INSERT ON dna_sources ${unclassify}
    CREATE TRIGGER rollback_address_written AFTER UPDATE OF project_id,lead_id,email,source_url,found_at
      ON lead_website_emails ${unverified}
    CREATE TRIGGER rollback_address_added AFTER INSERT ON lead_website_emails ${unverified}
    CREATE TRIGGER rollback_contacts_erased AFTER UPDATE OF contacts_erased_at ON leads
      WHEN NEW.contacts_erased_at IS NOT NULL BEGIN ${remove} END;
    CREATE TRIGGER rollback_company_deleted AFTER DELETE ON leads BEGIN ${remove} END;
    CREATE TRIGGER rollback_withdrawn BEFORE INSERT ON lead_website_emails ${protectWithdrawal}
    CREATE TRIGGER rollback_withdrawn_update BEFORE UPDATE OF project_id,lead_id,email
      ON lead_website_emails ${protectWithdrawal}
  `);
  db.prepare("INSERT INTO meta(key,value) VALUES('company_rollback',?)").run(at);
  return report;
}

let db;
try {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const [dir] = args.filter(arg => arg !== '--apply');
  if (!dir || dir.startsWith('--') || args.length !== (apply ? 2 : 1)) throw new Error();
  db = new Database(join(dir, 'innovista.db'), { fileMustExist: true, readonly: !apply, timeout: 0 });
  if (apply) db.pragma('locking_mode = EXCLUSIVE');
  const run = db.transaction(() => rollback(db, apply));
  console.log(JSON.stringify(apply ? run.exclusive() : run()));
} catch {
  console.error('Rollback refused. Stop IMT and check the data folder before retrying.');
  process.exitCode = 1;
} finally {
  db?.close();
}
