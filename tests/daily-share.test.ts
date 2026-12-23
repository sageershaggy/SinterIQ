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
