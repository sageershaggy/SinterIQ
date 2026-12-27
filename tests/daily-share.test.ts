import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, line } from './lead-library-fixture';

test('daily share leaves an active import for its selected recipients', async (t) => {
  const { admin, auth, db, bulkImports, file } = await fixture(t);
  file('sample', [line(1)]);
  db.exec('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=1');
  await admin
    .post('/api/bulk-imports')
    .set(auth)
    .send({
      request_id: crypto.randomUUID(),
      project_id: 1,
      name: 'Workshop firms',
      criteria: {
        services: ['Web'],
        countries: ['uk'],
        quality: [1],
        priority: ['A'],
        contact: 'with',
      },
      total: 1,
      schedule: { kind: 'now' },
      afterwards: [1],
    })
    .expect(201);
  await admin
    .post('/api/bulk-imports/1/run')
    .set(auth)
    .send({ request_id: crypto.randomUUID(), revision: 1 })
    .expect(202);
  for (let i = 0; i < 3; i++) await bulkImports.tick();
  db.exec(`UPDATE leads SET status='QUALIFIED',score=90,latest_run_id=1,
    training_version=1,qualified_revision=revision WHERE project_id=1`);
  checkedCompany(db,1,db.prepare('SELECT id FROM leads WHERE project_id=1').pluck().get() as number);
  const ready = async () => {
    const res = await admin.get('/api/projects/1/assignment-rules/daily-share').expect(200);
    return res.body.ready.qualified;
  };
  assert.equal(await ready(), 0);
  await admin.post('/api/bulk-imports/runs/1/stop').set(auth).send({}).expect(200);
  assert.equal(await ready(), 1);
  db.exec('UPDATE bulk_import_runs SET timed_out=1; UPDATE leads SET latest_run_id=NULL');
  await admin
    .post('/api/bulk-imports/1/run')
    .set(auth)
    .send({ request_id: crypto.randomUUID(), revision: 1 })
    .expect(202);
  await bulkImports.tick();
  db.exec('UPDATE leads SET latest_run_id=1');
  assert.equal(await ready(), 0);
  await admin.post('/api/bulk-imports/runs/2/stop').set(auth).send({}).expect(200);
  assert.equal(await ready(), 1);
});

// With 99,000 imported companies these two counts stopped IMT for 40 and 14 seconds.
test('the daily share and catalog counts do not search every imported company', async (t) => {
  const { admin, db } = await fixture(t);
  db.exec(`UPDATE projects SET active_version=1,trained_revision=revision WHERE id=1;
    INSERT INTO lead_library_jobs(id,project_id,started_by,status,filters_json,target,include_overlaps,started_at,updated_at)
      VALUES (1,1,1,'DONE','{"service":"Web","countries":["uk"]}',9,0,'2026-01-01','2026-01-01'),
             (2,1,1,'DONE','{"service":"Web","countries":["uk","uae"]}',9,0,'2026-01-01','2026-01-01');
    INSERT INTO leads(id,project_id,name,name_key,country,created_at,updated_at)
      VALUES (901,1,'One','one','France','2026-01-01','2026-01-01'),
        (902,1,'Two','two','United Arab-Emirates','2026-01-01','2026-01-01');
    INSERT INTO lead_library_ledger VALUES (1,'a',901,1,'2026-01-01'),(1,'b',NULL,1,'2026-01-01'),
      (1,'c',902,2,'2026-01-01'),(1,'d',NULL,2,'2026-01-01');`);
  const sql: string[] = [];
  const original = db.prepare.bind(db);
  const prepare = t.mock.method(db, 'prepare', (query: string) => {
    sql.push(query);
    return original(query);
  });
  await admin.get('/api/projects/1/assignment-rules/daily-share').expect(200);
  const { body } = await admin.get('/api/lead-library/catalog?project=1').expect(200);
  prepare.mock.restore();
  assert.deepEqual(body.taken, [
    { service: 'Web', country: '', count: 1 },
    { service: 'Web', country: 'uk', count: 2 },
    { service: 'Web', country: 'unitedarabemirates', count: 1 },
  ]);
  const plan = (text: string) => {
    const query = sql.find((q) => q.includes('lead_library_ledger g') && q.includes(text))!;
    const names = [...new Set([...query.matchAll(/@(\w+)/g)].map((m) => m[1]))];
    const args = names.length ? [Object.fromEntries(names.map((n) => [n, '[]']))] : [1];
    return (db.prepare('EXPLAIN QUERY PLAN ' + query).all(...args) as { detail: string }[])
      .map((row) => row.detail)
      .join('\n');
  };
  // The open import's companies are listed once, instead of the whole ledger once per company.
  assert.match(plan('verdict'), /SEARCH g USING COVERING INDEX bulk_ledger_leads \(project_id=\? AND job_id=\?/);
  // A search in one country already names it, so the company is not read for it.
  assert.match(plan("'$.service'"), /CORRELATED SCALAR SUBQUERY \d+\nSEARCH l /);
});
