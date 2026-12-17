import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/database';
import { estimateTokens, reserve, settle, usedThisMonth } from '../server/assistant/budget';

const december = Date.parse('2026-12-31T23:59:59.999Z');
const january = december + 1;

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-budget-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir };
}

test('only one of two callers can reserve the last allowance', (t) => {
  const { db, dir } = fixture(t);
  const other = openDatabase(dir).db;
  try {
    reserve(db, 90, 100, december);
    assert.equal(usedThisMonth(other, december), 90);
    const id = reserve(db, 10, 100, december);
    assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.throws(() => reserve(other, 10, 100, december), { status: 409 });
    assert.equal(usedThisMonth(other, december), 100);
  } finally {
    other.close();
  }
});

test('settlement counts the reported usage once, even when it exceeds the estimate', (t) => {
  const { db } = fixture(t);
  const id = reserve(db, 50, 100, december);
  settle(db, id, 55);
  settle(db, id, 0);
  assert.equal(usedThisMonth(db, december), 55);
  const refused = reserve(db, 45, 100, december);
  settle(db, refused, 0);
  assert.equal(usedThisMonth(db, december), 55);
});

test('settling without usage keeps the estimate and closes the reservation', (t) => {
  const { db } = fixture(t);
  const id = reserve(db, 60, 100, december);
  settle(db, id, null);
  settle(db, id, 0);
  assert.equal(usedThisMonth(db, december), 60);
});

test('an open reservation still counts after a restart', (t) => {
  const { db, dir } = fixture(t);
  reserve(db, 80, 100, december);
  db.close();
  const restarted = openDatabase(dir).db;
  try {
    assert.equal(usedThisMonth(restarted, december), 80);
    assert.throws(() => reserve(restarted, 21, 100, december), { status: 409 });
  } finally {
    restarted.close();
  }
});

test('usage belongs to the UTC month of reservation even after a late settlement', (t) => {
  const { db } = fixture(t);
  const id = reserve(db, 100, 100, december);
  assert.equal(usedThisMonth(db, january), 0);
  reserve(db, 100, 100, january);
  settle(db, id, 35);
  assert.equal(usedThisMonth(db, december), 35);
  assert.equal(usedThisMonth(db, january), 100);
});

test('estimate rounds up the complete UTF-8 request size and adds the output allowance', () => {
  // Eight bytes of JSON, ten for the five Arabic letters and one for the exclamation mark.
  assert.equal(estimateTokens(JSON.stringify({ q: 'مرحبا!' }), 50), 60);
});
