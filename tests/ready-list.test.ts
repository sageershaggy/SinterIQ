import { checkedCompany } from './company-check-fixture';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { openDatabase, type DB } from '../server/database';
import { addressProof, assertCanContact } from '../server/send-gate';
import { assertExportCoverage } from '../server/workspace-export';
import { facetParams, parseFacetParams } from '../shared/lead-filters';
import { fixture } from './lead-library-fixture';

const base = '/api/projects/1';
const share = base + '/assignment-rules/daily-share';
const filter = {
  match: 'all',
  groups: [
    {
      match: 'all',
      conditions: [
        { field: 'fit_score', op: 'at_least', value: 70 },
        { field: 'confirmed_address', op: 'is', values: ['yes'] },
        { field: 'company_dna', op: 'is', values: ['yes'] },
      ],
    },
  ],
};

async function waitForChecks(db: DB) {
  const pending = db.prepare('SELECT 1 FROM confirmed_address_queue LIMIT 1');
  for (let n = 0; n < 1000 && pending.get(); n++) await delay(10);
  assert.equal(pending.get(), undefined);
}

async function companies(t: TestContext, count: number) {
  const f = await fixture(t);
  const { db, admin } = f;
  db.exec(`
    UPDATE projects SET active_version=1,trained_revision=revision WHERE id=1;
    INSERT INTO accounts(id,username,name,role,password_hash,created_at)
      VALUES (2,'bda','BDA','researcher','','2026-12-22');
    INSERT INTO project_members VALUES (1,2,'Manager','2026-12-22');
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<${count})
    INSERT INTO leads(id,project_id,name,name_key,country,website,contact_email,created_at,updated_at,
                      status,score,latest_run_id,training_version,qualified_revision)
      SELECT i,1,'Firm '||i,'firm'||i,'UK','https://firm.test','info@firm.test','2026-12-22',
        '2026-12-22','QUALIFIED',90,i,1,1 FROM seq;`);
  const list = async (query: Record<string, string>) => {
    await waitForChecks(db);
    const { body } = await admin
      .get(base + '/leads')
      .query(query)
      .expect(200);
    return body.leads.map((l: { id: number }) => l.id).sort((a: number, b: number) => a - b);
  };
  return { ...f, list };
}

test('a confirmation alone is not a composer candidate and changes to saved addresses refresh the list', async (t) => {
  const { db, list } = await companies(t, 1);
  const yes = () => list({ confirmed_address: 'yes' });
  db.exec("INSERT INTO address_confirmations VALUES (1,1,'other@firm.test',datetime('now'),1,'Phone')");
  assert.deepEqual(await yes(), []);
  db.exec("UPDATE leads SET company_email='other@firm.test' WHERE project_id=1 AND id=1");
  assert.deepEqual(await yes(), [1]);
  db.exec("UPDATE leads SET company_email='' WHERE project_id=1 AND id=1");
  assert.deepEqual(await yes(), []);
  // Simulate the previous release having already drained its queue with the wrong answer.
  const dir = dirname(db.name);
  db.exec(`INSERT INTO confirmed_address_leads VALUES (1,1);
    DELETE FROM meta WHERE key='confirmed_saved_candidates_v1'`);
  db.close();
  const next = openDatabase(dir).db;
  try {
    const stale = next.prepare('SELECT 1 FROM confirmed_address_leads WHERE project_id=1 AND lead_id=1');
    for (let i = 0; i < 50 && stale.get(); i++) await delay(20);
    assert.equal(stale.get(), undefined);
  } finally {
    next.close();
  }
});

test('positive company checks prefilter by indexed candidates in Daily share and both list queries', async (t) => {
  const { db, admin, auth } = await companies(t, 100);
  checkedCompany(db, 1, 10);
  await admin.put(share).set(auth).send({ enabled: true, daily_limit: 1, account_ids: [2] }).expect(200);
  const prepare = t.mock.method(db, 'prepare');
  await admin.get(share).expect(200);
  await admin.get(base + '/leads?company_checked=yes').expect(200);
  const run = await admin.post(share + '/run').set(auth).send({ confirm: true, up_to: 1 }).expect(200);
  assert.equal(run.body.assigned, 1);
  const queries = prepare.mock.calls.map(c => String(c.arguments[0]))
    .filter(q => q.includes('company_checks') && q.includes('FROM leads l'));
  prepare.mock.restore();
  assert.ok(queries.some(q => q.includes('@remaining')));
  assert.ok(queries.some(q => q.includes('LIMIT ? OFFSET ?')));
  for (const query of queries) {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + query.replaceAll('?', '1'))
      .all(...(query.includes('@id') ? [{ id: 1, country: '', checking: '[]', remaining: 1 }] : [])) as { detail: string }[];
    const steps = plan.map(row => row.detail).join('\n');
    assert.match(steps, /SEARCH company_checks USING .*company_checks_latest \(project_id=\?\)/);
    assert.match(steps, /SEARCH l USING .*rowid=\?/);
  }
});

test('proof is project and site specific, while recipient blocks and the limit follow the address', async (t) => {
  const { db, list } = await companies(t, 6);
  const yes = () => list({ confirmed_address: 'yes' });
  db.exec(`
    INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at) VALUES
      (1,1,'Info@Firm.test','https://www.firm.test/contact','today'),
      (1,2,'hr@firm.test','https://firm.test','today'),
      (1,3,'info@firm.test','https://elsewhere.test','today'),
      (1,3,'hello@agency.test','https://firm.test','today'),
      (1,4,'invalid','https://firm.test','today'),
      (2,5,'info@firm.test','https://firm.test','today');
    INSERT INTO address_confirmations VALUES
      (1,6,'info@firm.test','today',1,'Phone'),(1,2,'privacy@firm.test','today',1,'Phone');`);
  assert.deepEqual(await yes(), [1, 6]);
  assert.deepEqual(await list({ confirmed_address: 'no' }), [2, 3, 4, 5]);
  const lead = { project_id: 1, id: 1, website: 'https://new.test', country: 'UK' };
  db.exec("UPDATE leads SET website='https://new.test' WHERE project_id=1 AND id=1");
  assert.deepEqual(await yes(), [6]);
  db.exec("INSERT INTO website_moves VALUES (1,1,'https://firm.test','https://new.test','','',0)");
  assert.equal(addressProof(db, lead)('info@firm.test'), 'website');
  assert.deepEqual(await yes(), [1, 6]);
  db.exec('UPDATE website_moves SET kept=1 WHERE project_id=1 AND lead_id=1');
  assert.deepEqual(await yes(), [6]);
  db.exec(
    "UPDATE lead_website_emails SET source_url='https://new.test' WHERE project_id=1 AND lead_id=1",
  );
  db.exec(
    "INSERT INTO email_bounces(recipient,project_id,source,created_at) VALUES ('info@firm.test',2,'SMTP','today')",
  );
  assert.deepEqual(await yes(), []);
  db.exec(`DELETE FROM email_bounces WHERE project_id=2;
    INSERT INTO email_suppressions(recipient,reason,created_at) VALUES ('info@firm.test','Opt out','today');
    UPDATE leads SET company_email='other@firm.test' WHERE project_id=1 AND id=6;
    INSERT INTO address_confirmations VALUES (1,6,'other@firm.test','today',1,'Phone')`);
  assert.deepEqual(await yes(), [6]);
  db.exec(`DELETE FROM address_confirmations WHERE project_id=1 AND email='other@firm.test';
    DELETE FROM email_suppressions WHERE recipient='info@firm.test';
    INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES (1,3,'Info@Firm.test','','','SENT','BDA','today');
    INSERT INTO email_deliveries(project_id,lead_id,recipient,delivery_key,status,started_at)
      VALUES (2,0,'info@firm.test','one','SENT',1),(2,0,'info@firm.test','two','FAILED',2)`);
  assert.deepEqual(await yes(), [1, 6]);
  db.exec("UPDATE email_deliveries SET status='UNKNOWN' WHERE project_id=2 AND delivery_key='two'");
  assert.throws(() => assertCanContact(db, 'info@firm.test'), /three-email/);
  assert.deepEqual(await yes(), []);
  db.exec("UPDATE email_deliveries SET status='FAILED' WHERE project_id=2 AND delivery_key='two'");
  assert.deepEqual(await yes(), [1, 6]);
  db.exec(
    'DELETE FROM lead_website_emails WHERE project_id=1; DELETE FROM address_confirmations WHERE project_id=1',
  );
  assert.deepEqual(await yes(), []);
});

test('Companies, saved views and Daily share agree on finished DNA and address filters', async (t) => {
  const { db, admin, auth, list } = await companies(t, 5);
  db.exec(`
    INSERT INTO address_confirmations SELECT 1,id,'info@firm.test','today',1,'Phone' FROM leads WHERE id<>2;
    INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
      SELECT 1,id,'[]','[]','test','test','IMT','today' FROM leads WHERE id<>3;
    INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
      VALUES (2,3,'[]','[]','test','test','IMT','today'),(1,1,'[]','[]','test','test','IMT','today');
    UPDATE leads SET score=65 WHERE id=4 AND project_id=1;`);
  for(const id of [1,5]) checkedCompany(db,1,id);
  assert.deepEqual(await list({ company_dna: 'yes' }), [1, 2, 4, 5]);
  assert.deepEqual(await list({ company_dna: 'no' }), [3]);
  assert.deepEqual(await list({ match: JSON.stringify(filter) }), [1, 5]);
  const filters = { confirmed_address: 'yes', company_dna: 'no' };
  const view = await admin
    .post(base + '/saved-views')
    .set(auth)
    .send({ name: 'Needs DNA', page: 'companies', filters })
    .expect(201);
  const parsed = parseFacetParams(new URLSearchParams(view.body.filters).toString());
  assert.deepEqual(await list(Object.fromEntries(facetParams(parsed))), [3]);
  await admin.get(base + '/leads?confirmed_address=maybe').expect(400);
  await admin.get(base + '/leads?company_dna=pending').expect(400);
  const { body } = await admin
    .put(share)
    .set(auth)
    .send({ enabled: true, daily_limit: 10, account_ids: [2], filter })
    .expect(200);
  assert.deepEqual(body.ready, { qualified: 2, review: 0 });
  const run = await admin
    .post(share + '/run')
    .set(auth)
    .send({ confirm: true, up_to: 10 })
    .expect(200);
  assert.equal(run.body.assigned, 2);
  assert.deepEqual(run.body.ready, { qualified: 0, review: 0 });
  assert.deepEqual(
    db
      .prepare('SELECT lead_id FROM daily_share_assignments WHERE project_id=1 ORDER BY lead_id')
      .pluck()
      .all(),
    [1, 5],
  );
});

test('released Assigned and New companies are eligible once, unless contact, a hold or delivery precludes it', async (t) => {
  const { db, admin, auth } = await companies(t, 14);
  for(let id=1;id<=14;id++) checkedCompany(db,1,id);
  db.exec(`
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      SELECT 1,id,'NEW','ASSIGNED','IMT','today' FROM leads WHERE id<>1;
    INSERT INTO email_deliveries(project_id,lead_id,recipient,delivery_key,status,started_at)
      VALUES (1,3,'a@firm.test','one','SENT',1),(1,4,'b@firm.test','two','SENDING',1),
             (1,5,'c@firm.test','three','UNKNOWN',1);
    INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES (1,6,'d@firm.test','','','SENT','BDA','today');
    INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at)
      VALUES (1,7,'NO_ANSWER','','BDA','today');
    INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
      from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
      VALUES ('a','1',1,'x','[]','e@firm.test','','','Re','Yes','today',1,8,'today');
    INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at)
      VALUES (1,9,'REPLIED','','BDA','today');
    UPDATE leads SET outreach_hold='NEEDS_REVIEW' WHERE project_id=1 AND id=10;
    UPDATE leads SET outreach_status='REPLIED' WHERE project_id=1 AND id=11;
    INSERT INTO daily_share_assignments VALUES(1,'2026-01-01',12,2);
    UPDATE leads SET assigned_to=2 WHERE project_id=1 AND id=13;
    INSERT INTO scheduled_emails(project_id,lead_id,account_id,created_by,to_email,subject,
      lead_revision,scheduled_for,created_at,updated_at)
      VALUES(1,14,2,'BDA','f@firm.test','Hi',1,100,'today','today');`);
  const { body } = await admin
    .put(share)
    .set(auth)
    .send({ enabled: true, daily_limit: 10, account_ids: [2] })
    .expect(200);
  assert.deepEqual(body.ready, { qualified: 2, review: 0 });
  const run = await admin
    .post(share + '/run')
    .set(auth)
    .send({ confirm: true, up_to: 10 })
    .expect(200);
  assert.equal(run.body.assigned, 2);
  assert.deepEqual(
    db
      .prepare('SELECT id FROM leads WHERE project_id=1 AND assigned_to=2 ORDER BY id')
      .pluck()
      .all(),
    [1, 2, 13],
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM lead_status_events WHERE project_id=1 AND lead_id IN (1,2) AND to_status='ASSIGNED'",
      )
      .pluck()
      .get(),
    2,
  );
  db.exec('UPDATE leads SET assigned_to=NULL WHERE project_id=1 AND id IN (1,2)');
  assert.deepEqual((await admin.get(share).expect(200)).body.ready, { qualified: 0, review: 0 });
});

test('upgrade replaces legacy triggers and checks existing proof alongside live changes', async (t) => {
  const { db } = await companies(t, 205);
  const dir = dirname(db.name);
  db.exec(`INSERT INTO address_confirmations SELECT 1,id,'info@firm.test','today',1,'Phone' FROM leads;
    DELETE FROM confirmed_address_queue;
    DELETE FROM meta WHERE key='confirmed_addresses_v2';
    INSERT INTO meta VALUES ('confirmed_addresses_v1','done');
    INSERT INTO confirmed_address_leads VALUES (1,205);
    DROP TRIGGER confirmed_site_change;
    CREATE TRIGGER confirmed_site_change AFTER UPDATE OF website ON leads
      BEGIN SELECT imt_site(NEW.website), imt_sales_email(NEW.contact_email); END;`);
  db.close();
  const next = openDatabase(dir).db;
  try {
    assertExportCoverage(next);
    assert.equal(
      next
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE sql LIKE '%imt_site(%' OR sql LIKE '%imt_sales_email(%'",
        )
        .get(),
      undefined,
    );
    const count = next
      .prepare('SELECT count(*) FROM confirmed_address_leads WHERE project_id=1')
      .pluck();
    assert.equal(count.get(), 0);
    next.exec('DELETE FROM address_confirmations WHERE project_id=1 AND lead_id=205');
    await waitForChecks(next);
    assert.equal(count.get(), 204);
  } finally {
    next.close();
  }
});

test('plain SQLite writes during rollback invalidate once per company and catch up on restart', async (t) => {
  const { db } = await companies(t, 2);
  const file = db.name;
  const matches = 'SELECT lead_id FROM confirmed_address_leads WHERE project_id=1 ORDER BY lead_id';
  db.exec(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at)
    SELECT 1,id,'info@firm.test',website,'today' FROM leads WHERE project_id=1`);
  await waitForChecks(db);
  assert.deepEqual(db.prepare(matches).pluck().all(), [1, 2]);
  db.close();

  const plain = new Database(file);
  try {
    plain.exec(`INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES (1,1,'Info@Firm.test','','','SENT','BDA','today')`);
    assert.deepEqual(plain.prepare(matches).all(), []);
    plain.exec(`
      INSERT INTO email_deliveries(project_id,lead_id,recipient,delivery_key,status,started_at)
        VALUES (1,1,'info@firm.test','one','SENT',1);
      UPDATE leads SET website='https://new.test' WHERE project_id=1 AND id=1;
      INSERT INTO website_moves VALUES (1,1,'https://firm.test','https://new.test','','',0);
      UPDATE lead_website_emails SET source_url='https://elsewhere.test' WHERE project_id=1 AND lead_id=2;
      UPDATE email_deliveries SET status='UNKNOWN' WHERE project_id=1 AND delivery_key='one';
      UPDATE email_messages SET status='SENT' WHERE project_id=1 AND lead_id=1;
    `);
    assert.equal(plain.prepare('SELECT count(*) FROM confirmed_address_queue').pluck().get(), 2);
    assert.deepEqual(plain.prepare(matches).all(), []);
  } finally {
    plain.close();
  }
  const next = openDatabase(dirname(file)).db;
  try {
    await waitForChecks(next);
    assert.deepEqual(next.prepare(matches).pluck().all(), [1]);
    assert.deepEqual(next.pragma('foreign_key_check'), []);
  } finally {
    next.close();
  }
});
