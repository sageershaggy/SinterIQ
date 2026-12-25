import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { reserveNow } from '../server/agy-quota';
import { teamHours, teamWorksBefore } from '../server/team-hours';
import { heldBack, noteWeekly } from '../server/weekly-keep';

const store = (t: TestContext) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
  return db;
};
/** A time of day in India. */
const india = (day: number, time: string) => Date.parse(`2026-01-0${day}T${time}:00+05:30`);
const usual = { start: 10, end: 20, zone: 'Asia/Kolkata' };

test('the team works before a limit renews only when some of 10 am to 8 pm is left', () => {
  const works = (from: [number, string], to: [number, string]) => teamWorksBefore(india(...to), india(...from), usual);
  assert.equal(works([5, '04:00'], [5, '04:59']), false, 'at night');
  assert.equal(works([5, '05:00'], [5, '10:00']), false, 'renews just as they begin');
  assert.equal(works([5, '05:01'], [5, '10:01']), true, 'their first minute');
  assert.equal(works([5, '12:00'], [5, '15:00']), true);
  assert.equal(works([5, '19:59'], [5, '23:00']), true, 'their last minute');
  assert.equal(works([5, '20:00'], [6, '01:00']), false, 'after work');
  assert.equal(works([5, '20:00'], [6, '10:30']), true, 'the next morning');
  assert.equal(works([5, '20:00'], [8, '02:00']), true, 'days ahead');
  assert.equal(works([5, '20:00'], [5, '19:00']), false, 'already renewed');
});

test('saved hours are used, and unusable ones fall back to the usual', (t) => {
  const db = store(t);
  const save = (value: string) => db.prepare("INSERT OR REPLACE INTO settings VALUES('team_hours',?)").run(value);
  assert.deepEqual(teamHours(db), usual);
  const other = { start: 9, end: 18, zone: 'Asia/Dubai' };
  save(JSON.stringify(other));
  assert.deepEqual(teamHours(db), other);
  for (const wrong of ['{', 'null', '{"start":20,"end":10,"zone":"Asia/Dubai"}', '{"start":9,"end":18,"zone":"Nowhere"}']) {
    save(wrong);
    assert.deepEqual(teamHours(db), usual);
  }
});

test('agy keeps its reserve for the team and gives it to bulk work at night, each limit on its own', (t) => {
  const db = store(t), saved = { weekly: 0.2, fiveHour: 0.15 };
  const quota = (fiveHour: number, weekly: number) =>
    db.prepare("INSERT OR REPLACE INTO settings VALUES('agy_quota_state',?)").run(JSON.stringify({
      weekly: { remaining: 0.5, resetsAt: new Date(weekly).toISOString() },
      fiveHour: { remaining: 0.18, resetsAt: new Date(fiveHour).toISOString() },
      observedAt: new Date(fiveHour - 1000).toISOString(),
    }));
  assert.deepEqual(reserveNow(db, saved, india(5, '04:00')), saved, 'no reading');
  quota(india(5, '04:59'), india(8, '23:24'));
  assert.deepEqual(reserveNow(db, saved, india(5, '04:00')), { weekly: 0.2, fiveHour: 0.05 });
  assert.deepEqual(reserveNow(db, saved, india(5, '05:10')), saved, 'renewed, not read yet');
  quota(india(5, '13:00'), india(8, '23:24'));
  assert.deepEqual(reserveNow(db, saved, india(5, '09:00')), saved, 'they begin before it renews');
  quota(india(8, '22:00'), india(8, '23:24'));
  assert.deepEqual(reserveNow(db, saved, india(8, '20:30')), { weekly: 0.05, fiveHour: 0.05 }, 'the last evening');
});

test('an import may use the last part of a week when nobody works before it renews', (t) => {
  const db = store(t), resets = india(8, '23:24');
  const note = (at: number, used: number) =>
    noteWeekly(db, 'agy', { used, resetsAt: new Date(resets).toISOString(), observedAt: new Date(at).toISOString() });
  note(india(8, '18:00'), 70);
  note(india(8, '19:30'), 90);
  assert.ok(heldBack(db, 'agy', 20, india(8, '19:30'), 5));
  assert.equal(heldBack(db, 'agy', 20, india(8, '20:01'), 5), null);
});
