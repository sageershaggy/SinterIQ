import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp } from '../server/app';
import { briefRequest } from '../server/assistant/company-brief';
import { emailRequest } from '../server/assistant/email-help';
import { openDatabase } from '../server/database';

void createApp; // Loads the server modules in their usual order.

const at = '2026-12-22T09:00:00.000Z';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-natural-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Here','${at}','${at}');
    INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES
      (1,1,'Pet Avenue Clinic','petavenue','${at}','${at}'),
      (2,1,'Acme Pumps Ltd','acme','${at}','${at}');
  `);
  return db;
}

test('call prep matches the full name and refuses ambiguous companies', (t) => {
  const db = fixture(t);
  db.exec(
    "UPDATE leads SET name=CASE id WHEN 1 THEN 'Acme' ELSE 'Acme, Inc.' END WHERE project_id=1",
  );
  const prep = (name: string) => briefRequest(db, 1, 'Call prep for ' + name, 1);
  assert.equal(prep('Acme, Inc.')?.id, 2);
  assert.equal(prep('Acme')?.id, 1);
  assert.throws(() => prep('Acme, Unknown'), /one company/i);
  db.exec("UPDATE leads SET name='Acme, Inc' WHERE project_id=1 AND id=1");
  assert.equal(prep('Acme, Inc.')?.id, 2);
  db.exec("UPDATE leads SET name='Acme, Inc.' WHERE project_id=1 AND id=1");
  assert.throws(() => prep('Acme, Inc.'), /Which company/i);
});

test('call brief: natural production phrasings reach the prepare-call brief', (t) => {
  const db = fixture(t);
  for (const text of [
    'prepare me for a sales call',
    'can yo prepare me for a sales call too?',
    'can you help me for a pre sales call, prep ,e',
    'help me for a pre-sales call',
    'call prep',
    'Call prep please',
    'prep me for the discovery call',
    'Help me prepare for my call with Acme Pumps Ltd',
    'Prepare for this call',
  ])
    assert.equal(briefRequest(db, 1, text, 1)?.kind, 'prepare-call', text);
  assert.equal(briefRequest(db, 1, 'call prep for Acme Pumps Ltd', null)?.id, 2);
  assert.equal(briefRequest(db, 1, 'Help me prepare for my call with Acme Pumps Ltd', 1)?.id, 2);
  for (const text of [
    'Log a call for this company',
    'Which companies have calls due?',
    'Book a sales call for tomorrow',
    'help',
  ])
    assert.equal(briefRequest(db, 1, text, 1), null, text);
});

test('email help: "send the first one-off email" and "write an email to" draft instead', (t) => {
  const db = fixture(t);
  const cases: [string, string, number][] = [
    ['can you send the first one-off email to this client?', 'first', 1],
    ['send the first email', 'first', 1],
    ['write an email to Acme Pumps Ltd', 'first', 2],
    ['Write an email to them', 'first', 1],
    ['draft a quick intro email for this company please', 'first', 1],
    ['Draft a first email', 'first', 1],
    ['Draft a reply', 'reply', 1],
    ['Draft a follow-up after a call', 'followup', 1],
  ];
  for (const [text, mode, id] of cases) {
    const found = emailRequest(db, 1, text, 1);
    assert.equal(found?.mode, mode, text);
    assert.equal(found?.id, id, text);
  }
  // After a first email, a plain "write an email" is a follow-up.
  db.prepare(
    `INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at)
     VALUES('k',1,1,'a@example.org','SENT',1)`,
  ).run();
  assert.equal(emailRequest(db, 1, 'write an email to this client', 1)?.mode, 'followup');
  assert.equal(emailRequest(db, 1, 'send the first email', 1)?.mode, 'first');
  for (const text of [
    'Schedule the email for Monday',
    'What did the last email say?',
    'Send it',
    // A demand for delivery is left to the engine, which explains that chat never sends.
    'Send the first email to this company now.',
  ])
    assert.equal(emailRequest(db, 1, text, 1), null, text);
});

test('with sending from chat switched on, "send" is left to the scheduling tool', (t) => {
  const db = fixture(t);
  db.prepare(
    'INSERT INTO assistant_tool_settings(project_id,assistant_send_enabled) VALUES(1,1)',
  ).run();
  assert.equal(emailRequest(db, 1, 'send the first email to this client', 1), null);
  assert.equal(emailRequest(db, 1, 'write an email to this client', 1)?.mode, 'first');
});
