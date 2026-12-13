import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WORKING_HOURS,
  formatWorkingHoursMessage,
  inWorkingHours,
  salesStep,
  waitState,
  workingMinutesBetween,
  type WorkingHours,
} from '../shared/sales';

test('workingMinutesBetween: Wednesday same day, Friday to Monday, Saturday to Monday, and overdue thresholds (Asia/Dubai)', () => {
  // Asia/Dubai is UTC+4 year-round.
  // 2026-01-14 is Wednesday, 2026-01-16 is Friday, 2026-01-17 is Saturday, 2026-01-19 is Monday.
  // Wed 10:00 Dubai (06:00Z) -> Wed 11:30 Dubai (07:30Z) = 90 minutes -> nearly (75% of 120)
  const wed90 = workingMinutesBetween(
    '2026-01-14T06:00:00.000Z',
    '2026-01-14T07:30:00.000Z',
    DEFAULT_WORKING_HOURS,
  );
  assert.equal(wed90, 90);
  assert.equal(waitState(wed90, DEFAULT_WORKING_HOURS.answer_within_minutes), 'nearly');
  assert.equal(waitState(89, DEFAULT_WORKING_HOURS.answer_within_minutes), 'ok');

  // Wed 10:00 Dubai -> Wed 12:00 Dubai = 120 minutes -> overdue
  const wed120 = workingMinutesBetween(
    '2026-01-14T06:00:00.000Z',
    '2026-01-14T08:00:00.000Z',
    DEFAULT_WORKING_HOURS,
  );
  assert.equal(wed120, 120);
  assert.equal(waitState(wed120, DEFAULT_WORKING_HOURS.answer_within_minutes), 'overdue');

  // Fri 17:30 Dubai (13:30Z) -> Mon 09:45 Dubai (05:45Z) = 30 + 45 = 75 minutes
  const friToMon = workingMinutesBetween(
    '2026-01-16T13:30:00.000Z',
    '2026-01-19T05:45:00.000Z',
    DEFAULT_WORKING_HOURS,
  );
  assert.equal(friToMon, 75);

  // Sat 12:00 Dubai (08:00Z) -> Mon 09:30 Dubai (05:30Z) = 30 minutes
  const satToMon = workingMinutesBetween(
    '2026-01-17T08:00:00.000Z',
    '2026-01-19T05:30:00.000Z',
    DEFAULT_WORKING_HOURS,
  );
  assert.equal(satToMon, 30);

  // from > to -> 0; from === to -> 0
  assert.equal(
    workingMinutesBetween(
      '2026-01-14T08:00:00.000Z',
      '2026-01-14T06:00:00.000Z',
      DEFAULT_WORKING_HOURS,
    ),
    0,
  );
  assert.equal(
    workingMinutesBetween(
      '2026-01-14T06:00:00.000Z',
      '2026-01-14T06:00:00.000Z',
      DEFAULT_WORKING_HOURS,
    ),
    0,
  );
});

test('inWorkingHours: Dubai boundaries and custom Sunday-Thursday schedule', () => {
  // Saturday 10:00 Dubai (06:00Z) -> false
  assert.equal(inWorkingHours('2026-01-17T06:00:00.000Z', DEFAULT_WORKING_HOURS), false);
  // Monday 08:30 Dubai (04:30Z) -> false
  assert.equal(inWorkingHours('2026-01-19T04:30:00.000Z', DEFAULT_WORKING_HOURS), false);
  // Monday 09:00 Dubai (05:00Z) -> true
  assert.equal(inWorkingHours('2026-01-19T05:00:00.000Z', DEFAULT_WORKING_HOURS), true);
  // Monday 17:30 Dubai (13:30Z) -> true
  assert.equal(inWorkingHours('2026-01-19T13:30:00.000Z', DEFAULT_WORKING_HOURS), true);
  // Monday 18:00 Dubai (14:00Z) -> false (exclusive end)
  assert.equal(inWorkingHours('2026-01-19T14:00:00.000Z', DEFAULT_WORKING_HOURS), false);

  assert.equal(
    formatWorkingHoursMessage(DEFAULT_WORKING_HOURS),
    'Calls are 09:00 to 18:00, Monday to Friday (Dubai time).',
  );

  // Custom Sunday-Thursday schedule (ISO: Sun=7, Mon=1..Thu=4)
  const sunThu: WorkingHours = {
    time_zone: 'Asia/Dubai',
    days: [1, 2, 3, 4, 7],
    start: '08:00',
    end: '17:00',
    answer_within_minutes: 120,
  };
  // Thursday 2026-01-15 16:30 Dubai (12:30Z) -> Sunday 2026-01-18 08:45 Dubai (04:45Z)
  // Thu 16:30..17:00 (30m) + Fri/Sat off + Sun 08:00..08:45 (45m) = 75m
  assert.equal(
    workingMinutesBetween('2026-01-15T12:30:00.000Z', '2026-01-18T04:45:00.000Z', sunThu),
    75,
  );
  // Sunday 10:00 Dubai (06:00Z) -> true; Friday 10:00 Dubai (06:00Z) -> false
  assert.equal(inWorkingHours('2026-01-18T06:00:00.000Z', sunThu), true);
  assert.equal(inWorkingHours('2026-01-16T06:00:00.000Z', sunThu), false);
});

test('workingMinutesBetween and inWorkingHours handle Europe/London daylight saving change days', () => {
  const londonMonFri: WorkingHours = {
    time_zone: 'Europe/London',
    days: [1, 2, 3, 4, 5],
    start: '09:00',
    end: '18:00',
    answer_within_minutes: 120,
  };
  // Spring forward: Sunday 2026-03-29 at 01:00 UTC (GMT -> BST, UTC+1).
  // Friday 2026-03-27 17:30 GMT (17:30Z) -> Monday 2026-03-30 09:45 BST (08:45Z)
  // Fri 17:30..18:00 GMT (30m) + Mon 09:00..09:45 BST (45m) = 75m
  assert.equal(
    workingMinutesBetween('2026-03-27T17:30:00.000Z', '2026-03-30T08:45:00.000Z', londonMonFri),
    75,
  );
  // Monday 2026-03-30 09:00 BST is 08:00Z -> inWorkingHours true; 18:00 BST is 17:00Z -> false
  assert.equal(inWorkingHours('2026-03-30T08:00:00.000Z', londonMonFri), true);
  assert.equal(inWorkingHours('2026-03-30T17:00:00.000Z', londonMonFri), false);

  // Sunday 2026-03-29 itself with Sunday working hours 00:00..03:00 (01:00 jumps to 02:00 -> only 120 real minutes)
  const londonSpringSun: WorkingHours = {
    time_zone: 'Europe/London',
    days: [7],
    start: '00:00',
    end: '03:00',
    answer_within_minutes: 120,
  };
  assert.equal(
    workingMinutesBetween('2026-03-29T00:00:00.000Z', '2026-03-29T03:00:00.000Z', londonSpringSun),
    120,
  );

  // Fall back: Sunday 2026-10-25 at 01:00 UTC (BST -> GMT, clocks go 02:00 -> 01:00).
  // Friday 2026-10-23 17:30 BST (16:30Z) -> Monday 2026-10-26 09:45 GMT (09:45Z) = 75m
  assert.equal(
    workingMinutesBetween('2026-10-23T16:30:00.000Z', '2026-10-26T09:45:00.000Z', londonMonFri),
    75,
  );
  // Monday 2026-10-26 08:30 GMT (08:30Z) -> false; 09:00 GMT (09:00Z) -> true
  assert.equal(inWorkingHours('2026-10-26T08:30:00.000Z', londonMonFri), false);
  assert.equal(inWorkingHours('2026-10-26T09:00:00.000Z', londonMonFri), true);

  // Sunday 2026-10-25 with 00:00..03:00 BST->GMT spans 4 real hours = 240 real minutes
  assert.equal(
    workingMinutesBetween('2026-10-24T22:00:00.000Z', '2026-10-25T04:00:00.000Z', londonSpringSun),
    240,
  );
});

test('salesStep classifies all six tabs including D6 Later return', () => {
  const today = '2026-01-15';
  assert.equal(salesStep({ stage: 'WON', owner_id: 1, later_on: null, has_open_call: false }, today), 'closed');
  assert.equal(salesStep({ stage: 'LOST', owner_id: null, later_on: '2026-02-01', has_open_call: false }, today), 'closed');
  assert.equal(salesStep({ stage: 'LATER', owner_id: 1, later_on: '2026-01-16', has_open_call: false }, today), 'later');
  // D6: Later date arrived (later_on <= today) with owner -> schedule
  assert.equal(salesStep({ stage: 'LATER', owner_id: 1, later_on: '2026-01-15', has_open_call: false }, today), 'schedule');
  // D6: Later date arrived and owner left (owner_id === null) -> new
  assert.equal(salesStep({ stage: 'LATER', owner_id: null, later_on: '2026-01-15', has_open_call: false }, today), 'new');
  assert.equal(salesStep({ stage: 'REPLIED', owner_id: null, later_on: null, has_open_call: false }, today), 'new');
  assert.equal(salesStep({ stage: 'PROPOSAL', owner_id: 1, later_on: null, has_open_call: false }, today), 'offer');
  assert.equal(salesStep({ stage: 'CALL_BOOKED', owner_id: 1, later_on: null, has_open_call: true }, today), 'call');
  assert.equal(salesStep({ stage: 'REPLIED', owner_id: 1, later_on: null, has_open_call: false }, today), 'schedule');
});
