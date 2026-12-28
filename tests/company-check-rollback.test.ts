import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { currentOwnPages } from '../server/dna-proof';
import { currentWebsiteEmails } from '../server/website-emails';
import { createFixture } from './send-gate-fixture';
import { openDatabase } from '../server/database';
import { assertExportCoverage } from '../server/workspace-export';
import { currentCheck, provenAddress } from '../server/company-check';
import { addressBatch } from '../server/confirmed-address';

test('restore requeues pending sightings after the legacy indexer consumed their jobs', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, dir, proj: { id: p } } = fx;
  const leads = [];
  for (const site of ['workshop-tools.de', 'hidden-tools.de']) {
    const lead = (await fx.admin('post', '/projects/' + p + '/leads', {
      name: site, website: 'https://' + site + '/',
    }).expect(201)).body;
    leads.push({ ...lead, email: 'desk@' + site });
  }
  const initial = addressBatch(db);
  while (initial.immediate()) { /* drain */ }
  db.close();
  execFileSync(process.execPath, ['scripts/company-check-rollback.mjs', dir, '--apply']);
  const old = new Database(join(dir, 'innovista.db'));
  try {
    const at = new Date().toISOString();
    for (const lead of leads) {
      const html = lead === leads[0] ? 'Products '.repeat(9000) + lead.email : '<div hidden>' + lead.email + '</div>';
      old.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at)
        VALUES(?,?,?,?,?)`).run(p, lead.id, lead.email, lead.website, at);
      old.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
        VALUES(?,?,'website',?,?,'hash',?,?)`).run(p, lead.id, lead.website, lead.email, at, gzipSync(html));
      // The legacy indexer lists both without reading publication_pending.
      old.prepare('INSERT INTO confirmed_address_leads VALUES(?,?)').run(p, lead.id);
      old.prepare('DELETE FROM confirmed_address_queue WHERE project_id=? AND lead_id=?').run(p, lead.id);
    }
  } finally {
    old.close();
  }
  const restored = openDatabase(dir).db;
  try {
    const listed = restored.prepare('SELECT lead_id FROM confirmed_address_leads WHERE project_id=?').pluck();
    assert.deepEqual(listed.all(p), []);
    assert.deepEqual(restored.prepare('SELECT lead_id FROM confirmed_address_queue WHERE project_id=? ORDER BY lead_id')
      .pluck().all(p), leads.map(lead => lead.id));
    const batch = addressBatch(restored);
    while (batch.immediate()) { /* drain */ }
    assert.deepEqual(listed.all(p), [leads[0].id]);
    assert.equal(restored.prepare('SELECT 1 FROM lead_website_emails WHERE project_id=? AND publication_pending=1').get(p), undefined);
    assert.ok(provenAddress(restored, leads[0], leads[0].email));
    assert.equal(provenAddress(restored, leads[1], leads[1].email), false);
  } finally {
    restored.close();
  }
});

test('legacy writes during rollback cannot inherit visible HTML or verified plain text', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, dir, proj: { id: p } } = fx;
  const lead = await fx.createQualifiedLead('Stored Works');
  const email = 'desk@workshop-1.example';
  const words = 'Stored Works manufactures industrial pumps. ' + email;
  const at = new Date().toISOString();
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,content_type,html_gz)
    VALUES(?,?,'website',?,?,'hash',?,?,?)`);
  add.run(p, lead.id, lead.website, words, at, 'text/html', gzipSync(words));
  add.run(p, lead.id, lead.website + '/contact', words, at, 'text/plain', null);
  db.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at,last_seen_at)
    VALUES(?,?,?,?,?,?)`).run(p, lead.id, email, lead.website, at, at);
  assert.ok(provenAddress(db, lead, email));
  db.close();
  execFileSync(process.execPath, ['scripts/company-check-rollback.mjs', dir, '--apply']);
  const old = new Database(join(dir, 'innovista.db'));
  try {
    old.prepare(`UPDATE dna_sources SET html_gz=?,fetched_at=? WHERE project_id=? AND lead_id=?`)
      .run(gzipSync('<div hidden>' + words + '</div>'), at, p, lead.id);
    old.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
      VALUES(?,?,'website',?,?,'hash',?)`).run(p, lead.id, lead.website + '/team', words, at);
    old.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at)
      VALUES(?,?,?,?,?)`).run(p, lead.id, 'new@workshop-1.example', lead.website + '/team', at);
  } finally {
    old.close();
  }
  const upgraded = openDatabase(dir).db;
  try {
    assert.deepEqual([...currentOwnPages(upgraded, lead).values()].map(row => row.text), ['', '', '']);
    assert.equal(provenAddress(upgraded, lead, email), false);
    assert.deepEqual(currentWebsiteEmails(upgraded, lead), []);
    assert.equal(upgraded.prepare(`SELECT count(*) FROM dna_sources WHERE project_id=? AND lead_id=?
      AND (proof_text IS NOT NULL OR content_type IS NOT NULL)`).pluck().get(p, lead.id), 0);
  } finally {
    upgraded.close();
  }
});

test('rollback blocks withdrawn ownership and email updates and restores over legacy conflicts', async (t) => {
  const fx = await createFixture();
  const handles: Database.Database[] = [];
  t.after(() => {
    for (const conn of handles) if (conn.open) conn.close();
    fx.dispose();
  });
  const {
    db,
    dir,
    proj: { id: p },
  } = fx;
  const a = await fx.createQualifiedLead('First');
  const b = await fx.createQualifiedLead('Second');
  const address = 'shared@works.example';
  const add =
    db.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at,not_seen_at)
    VALUES(?,?,?,?,'found',?)`);
  add.run(p, a.id, address, a.website, 'withdrawn');
  add.run(p, b.id, address, b.website, null);
  add.run(p, a.id, 'other@works.example', a.website, null);
  db.close();
  execFileSync(process.execPath, ['scripts/company-check-rollback.mjs', dir, '--apply']);
  const old = new Database(join(dir, 'innovista.db'), { fileMustExist: true });
  handles.push(old);
  const move = old.prepare(
    'UPDATE OR IGNORE lead_website_emails SET lead_id=? WHERE project_id=? AND lead_id=? AND email=?',
  );
  assert.equal(move.run(a.id, p, b.id, address).changes, 0);
  assert.equal(
    old
      .prepare('UPDATE lead_website_emails SET email=? WHERE project_id=? AND lead_id=?')
      .run(address.toUpperCase(), p, a.id).changes,
    0,
  );
  // A database already rolled back with the earlier script can contain a conflict.
  old.exec('DROP TRIGGER IF EXISTS rollback_withdrawn_update');
  assert.equal(move.run(a.id, p, b.id, address).changes, 1);
  old.close();
  const upgraded = openDatabase(dir).db;
  handles.push(upgraded);
  assert.deepEqual(
    upgraded
      .prepare(
        'SELECT not_seen_at FROM lead_website_emails WHERE project_id=? AND lead_id=? AND email=?',
      )
      .pluck()
      .all(p, a.id, address),
    ['withdrawn'],
  );
});

test('rollback identity edits retire a confirmation even after an earlier identity change', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const {
    db,
    dir,
    proj: { id: p },
  } = fx;
  const lead = await fx.createQualifiedLead('Changed');
  db.prepare("UPDATE leads SET country='France' WHERE project_id=? AND id=?").run(p, lead.id);
  db.prepare(
    "INSERT INTO address_confirmations VALUES (?,?,?,max(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),1,'Phone')",
  ).run(p, lead.id, lead.contact_email, new Date().toISOString());
  assert.ok(provenAddress(db, lead, lead.contact_email));
  db.close();
  execFileSync(process.execPath, ['scripts/company-check-rollback.mjs', dir, '--apply']);
  const old = new Database(join(dir, 'innovista.db'), { fileMustExist: true });
  try {
    old.prepare("UPDATE leads SET country='Spain' WHERE project_id=? AND id=?").run(p, lead.id);
    old
      .prepare(
        `INSERT INTO lead_field_history
      (project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by)
      VALUES(?,?,'country','France','Spain','person','','',datetime('now','+2 seconds'),'Manager')`,
      )
      .run(p, lead.id);
  } finally {
    old.close();
  }
  const upgraded = openDatabase(dir).db;
  try {
    assert.equal(provenAddress(upgraded, lead, lead.contact_email), false);
  } finally {
    upgraded.close();
  }
});

test('erasing contacts through a legacy write clears all personal check data', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, proj: { id: p } } = fx;
  const lead = await fx.createQualifiedLead('Erased Works');
  db.prepare("UPDATE leads SET country='France' WHERE project_id=? AND id=?").run(p, lead.id);
  const history = db.prepare('SELECT email FROM address_confirmation_history WHERE project_id=? AND lead_id=?');
  assert.ok(history.get(p, lead.id));
  db.prepare("UPDATE leads SET contacts_erased_at='erased' WHERE project_id=? AND id=?").run(p, lead.id);
  const check = currentCheck(db, lead);
  assert.deepEqual(check.recipients, []);
  assert.deepEqual(check.evidence, []);
  assert.equal(history.get(p, lead.id), undefined);
});

test('rollback hides withdrawals, stops repairs, permits the old export and respects erasure on upgrade', async (t) => {
  const fx = await createFixture();
  const handles: Database.Database[] = [];
  t.after(() => {
    for (const conn of handles) if (conn.open) conn.close();
    fx.dispose();
  });
  const { db, dir, proj: { id: p }, adminId } = fx;
  const kept = await fx.createQualifiedLead('Kept Works');
  const erased = await fx.createQualifiedLead('Removed Works');
  for (const lead of [kept, erased]) {
    db.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at,last_seen_at,not_seen_at)
      VALUES(?,?,?,?,'found','seen','withdrawn')`).run(p, lead.id, lead.contact_email, lead.website);
    db.prepare("UPDATE leads SET country='France' WHERE project_id=? AND id=?").run(p, lead.id);
  }
  db.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at)
    VALUES(?,?,'other@works.example',?,'found')`).run(p, kept.id, kept.website);
  const job = db.prepare(`INSERT INTO qualification_jobs(project_id,status,scope,task,training_version,training_revision,
    total,created_by_id,created_by,created_at,updated_at,current_lead_id)
    VALUES(?,'RUNNING','ids','repair',1,1,1,?,'Manager','now','now',?)`).run(p, adminId, kept.id).lastInsertRowid;
  db.prepare(`INSERT INTO qualification_job_items(job_id,project_id,lead_id,status,worker,claim_id)
    VALUES(?,?,?,'PENDING','agy','claim')`).run(job, p, kept.id);
  const tables = (conn: Database.Database) =>
    conn.prepare<[], string>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all();
  const parked = new Set([
    'company_checks', 'address_confirmation_history', 'flow_kits', 'email_test_sends',
    'audit_control', 'audit_queue', 'audit_journal', 'audit_changes', 'audit_readings',
  ]);
  const oldTables = tables(db).filter(name => !parked.has(name));
  db.prepare("UPDATE audit_control SET project_id=?,at_once=3,running=1,owner='old' WHERE id=1").run(p);
  for (const lead of [kept, erased]) {
    db.prepare('INSERT INTO audit_queue(project_id,lead_id,priority,updated_at) VALUES(?,?,-1,1)').run(p, lead.id);
    db.prepare('INSERT OR IGNORE INTO audit_changes VALUES(?,?)').run(p, lead.id);
    db.prepare(`INSERT INTO audit_readings VALUES(?,?,1,'model','own',1,'Company',
      'unclear',0,'','','{}',1,0,'Review','now')`).run(p, lead.id);
    db.prepare(`INSERT INTO audit_journal(project_id,lead_id,check_id,undo_json,version,created_at)
      VALUES(?,?,1,?,'v1','now')`).run(p, lead.id, JSON.stringify({ email: lead.contact_email }));
    db.prepare(`INSERT INTO email_test_sends(account_id,project_id,lead_id,mailbox_id,draft_hash,started_at,addresses_json)
      VALUES(?,?,?,1,'draft',1,?)`).run(adminId, p, lead.id, JSON.stringify([lead.contact_email]));
  }
  const kit = db.prepare("INSERT INTO flow_kits(project_id,lead_id,script_json,share_hash) VALUES(?,?,?,?)");
  kit.run(p,kept.id,'{"story":"Keep"}','old-link');
  kit.run(p,erased.id,'{"story":"Erase"}',null);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['scripts/company-check-rollback.mjs', dir, ...args], { encoding: 'utf8' });
  assert.notEqual(run('--apply').status, 0, 'refuse a live database');
  db.close();
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout), {
    dryRun: true, withdrawn: 2, checks: 2, retired: 2, repairs: 1, pending: 1,
  });
  const connect = () => {
    const conn = new Database(join(dir, 'innovista.db'), { fileMustExist: true });
    handles.push(conn);
    return conn;
  };
  const before = connect();
  assert.equal(before.prepare('SELECT count(*) FROM lead_website_emails').pluck().get(), 3);
  assert.equal(before.prepare('SELECT status FROM qualification_jobs WHERE project_id=? AND id=?').pluck().get(p, job), 'RUNNING');
  before.close();
  const apply = run('--apply');
  assert.equal(apply.status, 0, apply.stderr);
  assert.equal(JSON.parse(run('--apply').stdout).alreadyApplied, true);
  const old = connect();
  assert.deepEqual(tables(old), oldTables);
  const plan = old.prepare(`EXPLAIN QUERY PLAN SELECT e.value FROM meta m CROSS JOIN json_each(m.value) e
    WHERE m.key GLOB 'company_rollback:lead_website_emails:*'`).all();
  assert.match(JSON.stringify(plan), /SEARCH m USING INDEX/);
  old.prepare(`INSERT OR IGNORE INTO lead_website_emails(project_id,lead_id,email,source_url,found_at)
    VALUES(?,?,?,?,'cached')`).run(p, kept.id, kept.contact_email, kept.website);
  assert.deepEqual(old.prepare('SELECT email FROM lead_website_emails WHERE project_id=?').pluck().all(p),
    ['other@works.example']);
  assert.equal(old.prepare('SELECT status FROM qualification_jobs WHERE project_id=? AND id=?').pluck().get(p, job), 'STOPPED');
  assert.deepEqual(old.prepare('SELECT lead_id,status,worker,claim_id FROM qualification_job_items WHERE project_id=? AND job_id=?')
    .get(p, job), { lead_id: kept.id, status: 'PENDING', worker: null, claim_id: null });
  old.close();
  // Source-only builds lack Git history. With it, open the same database in the rollback release.
  if (spawnSync('git', ['cat-file', '-e', '728514f^{commit}']).status === 0) {
    const copy = mkdtempSync(join(process.cwd(), 'tests', '.check-rollback-'));
    t.after(() => rmSync(copy, { recursive: true, force: true }));
    execFileSync('git', ['archive', '--format=tar', '-o', join(copy, 'old.tar'), '728514f', 'server', 'shared', 'package.json']);
    execFileSync('tar', ['-xf', 'old.tar'], { cwd: copy });
    const prior = (name: string) => import(pathToFileURL(join(copy, 'server', name + '.ts')).href);
    const { openDatabase: openOld } = await prior('database');
    const { exportAll } = await prior('workspace-export');
    const { addressProof } = await prior('send-gate');
    const legacy = openOld(dir).db;
    try {
      assert.equal(addressProof(legacy, kept)(kept.contact_email), null);
      assert.ok(exportAll(legacy, dir).bytes > 0);
    } finally {
      legacy.close();
    }
  } else t.diagnostic('728514f absent. Checked rollback table coverage only.');
  const writer = connect();
  writer.prepare("UPDATE leads SET contacts_erased_at='erased' WHERE project_id=? AND id=?").run(p, erased.id);
  assert.equal(writer.prepare("SELECT 1 FROM meta WHERE key GLOB 'company_rollback:*' AND value LIKE ?")
    .get('%' + erased.contact_email + '%'), undefined);
  writer.prepare("UPDATE leads SET name='Corrected' WHERE project_id=? AND id=?").run(p, kept.id);
  writer.close();
  const upgraded = openDatabase(dir).db;
  handles.push(upgraded);
  assertExportCoverage(upgraded);
  assert.deepEqual(upgraded.pragma('foreign_key_check'), []);
  assert.equal(upgraded.prepare("SELECT 1 FROM meta WHERE key GLOB 'company_rollback*'").get(), undefined);
  assert.deepEqual(upgraded.prepare('SELECT project_id,at_once,running,owner FROM audit_control WHERE id=1').get(),
    { project_id: p, at_once: 3, running: 0, owner: '' });
  for (const table of ['audit_queue', 'audit_changes', 'audit_journal', 'audit_readings', 'email_test_sends']) {
    assert.deepEqual(upgraded.prepare(`SELECT lead_id FROM ${table} WHERE project_id=?`).pluck().all(p), [kept.id]);
  }
  assert.deepEqual(upgraded.prepare('SELECT lead_id,script_json,share_hash FROM flow_kits WHERE project_id=?').all(p),
    [{lead_id:kept.id,script_json:'{"story":"Keep"}',share_hash:null}]);
  assert.deepEqual(upgraded.prepare('SELECT email,not_seen_at FROM lead_website_emails WHERE project_id=? AND not_seen_at IS NOT NULL')
    .all(p), [{ email: kept.contact_email, not_seen_at: 'withdrawn' }]);
  assert.deepEqual(currentCheck(upgraded, erased).recipients, []);
  assert.deepEqual(currentCheck(upgraded, erased).evidence, []);
  assert.equal(currentCheck(upgraded, kept).checked, false);
  assert.deepEqual(upgraded.prepare('SELECT email FROM address_confirmation_history WHERE project_id=?').pluck().all(p),
    [kept.contact_email]);
});
