import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nbaTick } from '../server/nba/worker';
import { nbaFixture, now } from './nba-fixture';

/** The project's counts scan every company. A bulk import repeats this work for each company. */
test('ranking companies never counts the whole project and lets other work in between', async (t) => {
  const f = nbaFixture(t);
  for (const id of [5, 6, 7]) f.lead(id, 'ASSIGNED');
  const read: string[] = [];
  const db = new Proxy(f.db, {
    get(target, name) {
      const value = Reflect.get(target, name, target);
      if (name === 'prepare')
        return (sql: string) => {
          read.push(sql);
          return target.prepare(sql);
        };
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  // Another person's request that arrives while the batch runs.
  let ranked = 0;
  let rankedBefore = -1;
  setImmediate(() => (rankedBefore = ranked));
  const queued = f.db.prepare('SELECT count(*) FROM nba_queue').pluck().get();
  assert.ok(Number(queued) >= 3);
  await nbaTick({ db, clock: () => Date.parse(now), engine: () => {
    ranked++;
    return null;
  } });
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_queue').pluck().get(), 0);
  assert.ok(read.some((sql) => /FROM projects p/.test(sql)));
  assert.ok(!read.some((sql) => /lead_count|FROM sales_handoffs h/.test(sql)));
  assert.ok(ranked >= 3);
  assert.equal(rankedBefore, 1);
});

test('website addresses of one company are found through an index on that company', (t) => {
  const { db } = nbaFixture(t);
  const plan = db
    .prepare('EXPLAIN QUERY PLAN SELECT email FROM lead_website_emails WHERE project_id=? AND lead_id=? ORDER BY id')
    .all(1, 5) as { detail: string }[];
  assert.match(plan[0].detail, /project_id=\? AND lead_id=\?/);
});
