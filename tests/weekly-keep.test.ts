import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { forgetWeekly, heldBack, noteWeekly, weeklyPace } from '../server/weekly-keep';
import { weeklyOutlook } from '../shared/weekly-keep';

const hour = 3_600_000;
const start = Date.parse('2026-01-05T00:00:00Z'), reset = start + 168 * hour;
const store = (t: TestContext) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
  return db;
};
const reading = (at: number, used: number, resets = reset) =>
  ({ used, resetsAt: new Date(resets).toISOString(), observedAt: new Date(at).toISOString() });
const at = (hours: number) => start + hours * hour;

test('a worker is held only when little is left and it would not last until the reset', (t) => {
  const db = store(t);
  assert.equal(heldBack(db, 'agy', 20, at(80)), null, 'no reading: it works as before');
  noteWeekly(db, 'agy', reading(at(80), 79));
  assert.equal(heldBack(db, 'agy', 20, at(80)), null, '21% is more than 20%');
  noteWeekly(db, 'agy', reading(at(81), 80));
  const hold = heldBack(db, 'agy', 20, at(81))!;
  assert.ok(hold.until > at(81) && hold.until < reset);
  assert.equal(heldBack(db, 'agy', 10, at(81)), null, 'a lower percent lets it go on');
  assert.equal(heldBack(db, 'agy', 20, reset + 1), null, 'a new week');
  noteWeekly(db, 'codex', reading(at(150), 80));
  assert.equal(heldBack(db, 'codex', 20, at(150)), null, '20% at 0.5% an hour outlasts 18 hours');
  noteWeekly(db, 'claude-1', reading(at(144), 70));
  noteWeekly(db, 'claude-1', reading(at(150), 85));
  assert.equal(weeklyPace(db, 'claude-1', at(150)), 2.5, 'the last hours count when they are faster');
  assert.ok(heldBack(db, 'claude-1', 20, at(150)));
});

test('a held worker does not come and go, also after a restart, and is back before the reset', (t) => {
  const db = store(t);
  noteWeekly(db, 'agy', reading(at(94), 70));
  noteWeekly(db, 'agy', reading(at(100), 82));
  const { until } = heldBack(db, 'agy', 20, at(100), 0, true)!;
  assert.equal(until, reset - 9 * hour, '18% at 2% an hour lasts nine hours');
  for (let h = 101; h < 159; h++) {
    noteWeekly(db, 'agy', reading(at(h), 82, reset + (h % 2) * 1000));
    assert.ok(heldBack(db, 'agy', 20, at(h), 0, true), 'hour ' + h);
  }
  const later = new Database(db.serialize());
  t.after(() => later.close());
  assert.ok(heldBack(later, 'agy', 20, at(158)), 'after a restart');
  assert.equal(heldBack(db, 'agy', 20, at(159.1)), null, 'the rest is used before it is lost');
  const { n } = db.prepare("SELECT length(value) n FROM settings WHERE key='ai_worker_weekly'").get() as { n: number };
  assert.ok(n < 2500, 'few readings are kept');
});

test('a new week, a used reset and another account start clean', (t) => {
  const db = store(t);
  const hold = () => {
    forgetWeekly(db, 'claude-1');
    noteWeekly(db, 'claude-1', reading(at(50), 90));
    assert.ok(heldBack(db, 'claude-1', 20, at(50), 0, true));
  };
  hold();
  noteWeekly(db, 'claude-1', reading(at(51), 0));
  assert.equal(heldBack(db, 'claude-1', 20, at(51)), null, 'the limit was reset by hand');
  hold();
  noteWeekly(db, 'claude-1', reading(at(51), 88, reset + 24 * hour));
  assert.equal(weeklyPace(db, 'claude-1', at(51)), 88 / 27, 'nothing of the earlier account is used');
  hold();
  forgetWeekly(db, 'claude-1');
  assert.equal(weeklyPace(db, 'claude-1', at(50)), null);
  hold();
  noteWeekly(db, 'claude-1', reading(at(49), 10));
  assert.ok(heldBack(db, 'claude-1', 20, at(50)), 'an older reading changes nothing');
  assert.equal(heldBack(db, 'claude-1', 20, at(51.9))!.probe, false);
  assert.equal(heldBack(db, 'claude-1', 20, at(52.1))!.probe, true, 'an old reading may be refreshed');
});

test('an unreadable setting never stops the checks', (t) => {
  const odd = JSON.stringify({ agy: { resets: reset, readings: [{ at: at(49), used: 89 }], holds: { '20+0': { toString: null } } } });
  for (const value of ['{', 'null', '{"agy":null}', '{"agy":{"resets":1,"readings":[]}}', odd]) {
    const db = store(t);
    db.prepare("INSERT INTO settings VALUES('ai_worker_weekly',?)").run(value);
    if (value !== odd) assert.equal(heldBack(db, 'agy', 20, at(1)), null, value);
    noteWeekly(db, 'agy', reading(at(50), 90));
    assert.ok(heldBack(db, 'agy', 20, at(50)), value);
  }
});

test('the form says in one line what a percent means for a worker', () => {
  const say = (used: number, pace: number | null, percent = 20, project = 1) => weeklyOutlook(
    { usage: { fiveHour: null, weekly: reading(at(100), used) }, weekly_pace: pace, weekly_reserved: { 2: 20 } }, percent, project, at(100));
  assert.equal(say(89, 1), '11% of its week left. It would pause now.');
  assert.equal(say(60, 1), '40% of its week left. It would pause at 20%.');
  assert.equal(say(60, 0.1), '40% of its week left. That lasts until the reset.');
  assert.equal(say(78, 1, 20, 2), '22% of its week left, 20% of it for other tools. It would pause now.');
  assert.equal(say(50, 1, 20, 2), '50% of its week left, 20% of it for other tools. It would pause at 40%.');
  assert.match(say(60, null), /No weekly reading yet/);
});

test('what other tools keep is never counted as left for IMT', (t) => {
  const db = store(t);
  noteWeekly(db, 'agy', reading(at(80), 59));
  assert.equal(heldBack(db, 'agy', 20, at(80), 20), null, '21% is left for IMT');
  noteWeekly(db, 'agy', reading(at(81), 60));
  assert.ok(heldBack(db, 'agy', 20, at(81), 20), '20% for daily work above 20% for other tools');
  assert.equal(heldBack(db, 'agy', 20, at(81)), null);
  noteWeekly(db, 'agy', reading(at(82), 85));
  assert.equal(heldBack(db, 'agy', 20, at(82), 20)!.until, reset, 'nothing is left before the reset');
});

test('a worker that came back is held again when it is too fast again', (t) => {
  const db = store(t);
  noteWeekly(db, 'agy', reading(at(130), 80));
  assert.ok(heldBack(db, 'agy', 20, at(130), 0, true));
  noteWeekly(db, 'agy', reading(at(148), 80));
  assert.equal(heldBack(db, 'agy', 20, at(148), 0, true), null);
  noteWeekly(db, 'agy', reading(at(150), 87));
  assert.ok(heldBack(db, 'agy', 20, at(150), 0, true), '13% at 3.5% an hour does not last 18 hours');
});

test('the page uses the pace of a held worker, and an answer without a reading clears it', (t) => {
  const db = store(t);
  noteWeekly(db, 'claude-1', reading(at(94), 70));
  noteWeekly(db, 'claude-1', reading(at(100), 82));
  heldBack(db, 'claude-1', 20, at(100), 0, true);
  noteWeekly(db, 'claude-1', reading(at(150), 82));
  assert.equal(weeklyPace(db, 'claude-1', at(150)), 2);
  noteWeekly(db, 'claude-1', undefined);
  assert.equal(weeklyPace(db, 'claude-1', at(150)), 2, 'no answer changes nothing');
  noteWeekly(db, 'claude-1', null);
  assert.equal(weeklyPace(db, 'claude-1', at(150)), null, 'another account');
});

test('an exact boundary counts, also for figures such as 0.34', (t) => {
  for (const share of [0.34, 0.55, 0.56]) {
    const db = store(t);
    noteWeekly(db, 'agy', reading(at(20), (1 - share) * 100));
    assert.ok(heldBack(db, 'agy', Math.round(share * 100), at(20)), String(share));
  }
});
