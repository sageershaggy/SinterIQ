import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readSuggestions } from '../server/assistant/suggestions';
import { daysAgo, nbaFixture, now, old } from './nba-fixture';

const at = Date.parse(now);
const snapshotFile = path.join(import.meta.dirname, 'fixtures', 'nba-suggestions-snapshot.json');

async function candidates() {
  return (await import('../server/nba/candidates')).candidatesFor;
}

test('qualified company with contact and no outreach offers add-to-sequence and draft-first-email', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(6, 'QUALIFIED');
  f.db.exec("UPDATE leads SET contact_email='private@example.org' WHERE id=6");
  const list = candidatesFor(f.db, f.project(), f.viewer(2), { type: 'company', id: 6 }, at, 'UTC');
  const ids = list.map((c) => c.id);
  assert.ok(ids.includes('sequence'), ids.join());
  assert.ok(ids.includes('draft'), ids.join());
  for (const id of ['sequence', 'draft'])
    assert.equal(list.find((c) => c.id === id)!.urgency, 'opportunity');
  const draft = list.find((c) => c.id === 'draft')!;
  assert.equal(draft.facts.contact_found, true);
  assert.equal(draft.facts.outreach_status, 'NOT_CONTACTED');
  assert.doesNotMatch(JSON.stringify(list), /private@example\.org/);
});

test('review: a mailbox that is not for sales is no reason to suggest an email', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(6, 'QUALIFIED');
  const ids = () =>
    candidatesFor(f.db, f.project(), f.viewer(2), { type: 'company', id: 6 }, at, 'UTC').map((c) => c.id);
  f.db.exec("UPDATE leads SET contact_email='',company_email='hr@example.org' WHERE id=6");
  assert.ok(!ids().some((id) => ['draft', 'sequence'].includes(id)), ids().join());
  f.db.exec("UPDATE leads SET company_email='info@example.org' WHERE id=6");
  assert.ok(ids().includes('draft'), ids().join());
});

test('both suggestion surfaces respect holds and opt-outs for drafts and follow-ups', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(6, 'QUALIFIED');
  f.lead(7, 'CONTACTED');
  f.db.exec(`UPDATE leads SET contact_email='Buyer@example.org' WHERE project_id=1;
    INSERT OR REPLACE INTO settings(key,value) VALUES('contact_rhythm',
      '{"steps":[{"channel":"email","delay_days":0},{"channel":"email","delay_days":1}]}')`);
  const offered = () => [6, 7].map((id) => {
    const viewer = f.viewer(2);
    const panel = readSuggestions(f.db, f.project(), viewer, false, 'leads', id, at, 'UTC');
    const ranked = candidatesFor(f.db, f.project(), viewer, { type: 'company', id }, at, 'UTC');
    return [panel.items, ranked].map((items) =>
      items.map((item) => item.id).filter((key) => ['draft', 'sequence', 'follow_up'].includes(key)),
    );
  });
  assert.deepEqual(offered(), [[['draft'], ['draft', 'sequence']], [['follow_up'], ['follow_up']]]);
  f.db.exec("UPDATE leads SET outreach_hold='NEEDS_REVIEW' WHERE project_id=1");
  assert.deepEqual(offered(), [[[], []], [[], []]]);
  f.db.exec(`UPDATE leads SET outreach_hold=NULL WHERE project_id=1;
    INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('buyer@example.org','Opted out','${old}')`);
  assert.deepEqual(offered(), [[[], []], [[], []]]);
});

test('assigned company with a 40-day-old check offers re-check first', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(3, 'ASSIGNED');
  f.checkRun(3, daysAgo(40));
  const list = candidatesFor(f.db, f.project(), f.viewer(2), { type: 'company', id: 3 }, at, 'UTC');
  assert.equal(list[0].id, 'check');
  assert.equal(list[0].facts.check_age_days, 40);
  // A fresh check is not offered again.
  f.lead(4, 'ASSIGNED');
  f.checkRun(4, daysAgo(5));
  const fresh = candidatesFor(
    f.db,
    f.project(),
    f.viewer(2),
    { type: 'company', id: 4 },
    at,
    'UTC',
  );
  assert.ok(!fresh.some((c) => c.id === 'check'));
});

test('time rules fire on view without a change', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(5, 'ASSIGNED');
  f.checkRun(5, daysAgo(40));
  f.task(5, 2, daysAgo(1));
  const company = candidatesFor(
    f.db,
    f.project(),
    f.viewer(2),
    { type: 'company', id: 5 },
    at,
    'UTC',
  );
  assert.equal(company[0].id, 'overdue');
  assert.equal(company[0].urgency, 'overdue');
  assert.equal(company[0].facts.overdue_tasks, 1);
  assert.doesNotMatch(JSON.stringify(company), /Secret task title/);
  // Today: the same overdue task is the first thing, read on view.
  const today = candidatesFor(
    f.db,
    f.project(),
    f.viewer(2),
    { type: 'page', view: 'today' },
    at,
    'UTC',
  );
  assert.equal(today[0].urgency, 'overdue');
  assert.equal(today[0].facts.overdue_tasks, 1);
  assert.doesNotMatch(JSON.stringify(today), /Secret task title/);
  // Another person's overdue task is not theirs to act on.
  assert.ok(
    !candidatesFor(f.db, f.project(), f.viewer(1), { type: 'page', view: 'today' }, at, 'UTC').some(
      (c) => c.urgency === 'overdue',
    ),
  );
});

test('sales lead with proposal idle 14 days offers next step', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(6, 'PROPOSAL', 2, daysAgo(14));
  f.db
    .prepare(
      "INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at,updated_at) VALUES(1,6,'Discuss','NOTE',3,'Manager',?,?)",
    )
    .run(daysAgo(14), daysAgo(14));
  f.db.prepare("UPDATE leads SET sales_next_step='Send pricing' WHERE id=6").run();
  const list = candidatesFor(
    f.db,
    f.project(),
    f.viewer(3),
    { type: 'sales_lead', id: 6 },
    at,
    'UTC',
  );
  const step = list.find((c) => c.id === 'next_step');
  assert.ok(step, list.map((c) => c.id).join());
  assert.equal(step.facts.deal_next_step_days, 14);
  assert.equal(step.facts.deal_stage, 'PROPOSAL');
  // A company that was never handed off is not a Sales lead.
  f.lead(7, 'QUALIFIED');
  assert.throws(
    () => candidatesFor(f.db, f.project(), f.viewer(3), { type: 'sales_lead', id: 7 }, at, 'UTC'),
    /not found/i,
  );
});

test('sales role never gets research candidates', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(1, 'NEW', null);
  f.lead(2, 'ASSIGNED', 3);
  f.checkRun(2, daysAgo(60));
  f.lead(3, 'QUALIFIED', 3);
  for (const id of [1, 2, 3]) {
    const ids = candidatesFor(
      f.db,
      f.project(),
      f.viewer(3),
      { type: 'company', id },
      at,
      'UTC',
    ).map((c) => c.id);
    for (const research of ['check', 'details', 'contact', 'assign', 'sequence', 'draft'])
      assert.ok(!ids.includes(research), id + ': ' + ids.join());
  }
});

test('candidates are ordered by urgency, then rule order', async (t) => {
  const candidatesFor = await candidates();
  const f = nbaFixture(t);
  f.lead(11, 'CALL_BOOKED', 2);
  f.handoff(11, 3);
  f.call(11, daysAgo(1));
  f.task(11, 1, daysAgo(2));
  const list = candidatesFor(
    f.db,
    f.project(),
    f.viewer(1),
    { type: 'company', id: 11 },
    at,
    'UTC',
  );
  const rank = { overdue: 0, due: 1, blocked: 2, opportunity: 3 };
  for (let i = 1; i < list.length; i++)
    assert.ok(rank[list[i - 1].urgency] <= rank[list[i].urgency], list.map((c) => c.id).join());
  assert.deepEqual(
    list.slice(0, 2).map((c) => c.id),
    ['outcome', 'overdue'],
  );
});

// Built once from the code before the rules moved into server/nba/candidates.ts
// (NBA_WRITE_SNAPSHOT=1). readSuggestions must keep returning exactly this.
test('readSuggestions record output is unchanged for existing stages', (t) => {
  const f = nbaFixture(t);
  const { db, lead, handoff, call, task, reply } = f;
  lead(1, 'NEW', null);
  lead(2, 'ASSIGNED');
  lead(3, 'ASSIGNED');
  lead(4, 'ASSIGNED');
  lead(5, 'QUALIFIED');
  lead(6, 'QUALIFIED');
  lead(7, 'QUALIFIED', 1);
  lead(8, 'REPLIED');
  lead(9, 'REPLIED');
  lead(10, 'CALL_BOOKED');
  lead(11, 'CALL_BOOKED');
  lead(12, 'ASSIGNED');
  lead(13, 'QUALIFIED');
  lead(14, 'ASSIGNED', null);
  lead(15, 'CONTACTED');
  lead(16, 'PROPOSAL');
  lead(17, 'WON');
  lead(18, 'LATER');
  lead(19, 'LOST', 1);
  db.exec(`UPDATE leads SET latest_run_id=id,training_version=2,qualified_revision=revision WHERE id IN(3,4);
 UPDATE leads SET training_version=1 WHERE id=4;
 UPDATE leads SET contact_email='private@example.org' WHERE id IN(6,7,15);
 UPDATE leads SET contact_phone='+441234567890',website='acme.example',industry='Pumps',country='DE' WHERE id=13;`);
  handoff(8, 3);
  handoff(10, 3);
  handoff(11, null);
  handoff(16, 3);
  handoff(18, 3, '2026-12-16');
  reply(8);
  call(10, '2026-12-18T10:00:00.000Z');
  call(11, daysAgo(1));
  task(12, 2, daysAgo(1));
  task(12, 1, daysAgo(3));
  task(13, 2, '2026-12-17T20:00:00.000Z');
  const out: Record<string, unknown> = {};
  for (let id = 1; id <= 19; id++)
    for (const user of [1, 2, 3])
      for (const viewing of [false, true])
        out[id + ':' + user + ':' + viewing] = readSuggestions(
          db,
          f.project(),
          f.viewer(user),
          viewing,
          'leads',
          id,
          at,
          'UTC',
        );
  void old;
  if (process.env.NBA_WRITE_SNAPSHOT === '1') {
    fs.mkdirSync(path.dirname(snapshotFile), { recursive: true });
    fs.writeFileSync(snapshotFile, JSON.stringify(out, null, 1) + '\n');
  }
  assert.deepEqual(out, JSON.parse(fs.readFileSync(snapshotFile, 'utf8')));
});
