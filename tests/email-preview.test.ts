import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './send-gate-fixture';
import { RecipientRejected } from '../server/email';
import { sentToday } from '../server/sending-policy';
import {
  blockedTestAddressSql,
  companyAddressesSql,
  installTestAddressIndexes,
  knownTestAddressSql,
} from '../server/email-test-addresses';

async function fixture(t: TestContext) {
  const f = await createFixture();
  t.after(() => f.dispose());
  const lead = await f.createQualifiedLead('North Pumps');
  const project = '/projects/' + f.proj.id;
  const email = project + '/leads/' + lead.id + '/email';
  const msg = {
    to: lead.contact_email,
    subject: 'Hello {{company}}',
    html: '<p>Hello {{contact_first_name}}, could we help {{company}}?</p>',
    preview_text: 'Ideas for {{company}}',
  };
  const addresses = {
    gmail: 'one@example.com',
    outlook: 'two@example.com',
    yahoo: 'three@example.com',
    other: 'four@example.com',
  };
  return {
    ...f,
    lead,
    project,
    email,
    msg,
    addresses,
    url: email + '/test',
    log: project + '/mailbox/email/tests',
  };
}

test('BDA sends separate merged test copies, preserving draft, stage, brand and all outreach counters', async (t) => {
  const {
    db,
    bda,
    admin,
    proj,
    mailboxId,
    getNow,
    sent,
    email,
    url,
    msg,
    addresses,
    log,
    bdaId,
    lead,
  } = await fixture(t);
  await bda('put', email + '/draft', { ...msg, revision: 0 }).expect(200);
  const state = () => ({
    draft: db
      .prepare('SELECT * FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
      .get(proj.id, lead.id, bdaId),
    brand: db
      .prepare('SELECT brand_fixed_at FROM leads WHERE project_id=? AND id=?')
      .get(proj.id, lead.id),
    today: sentToday(db, mailboxId, getNow(), 'UTC'),
    counts: [
      'email_messages',
      'email_deliveries',
      'outreach_events',
      'lead_status_events',
      'funnel_enrollments',
      'unsubscribe_tokens',
      'scheduled_emails',
    ].map((table) =>
      db
        .prepare('SELECT count(*) FROM ' + table)
        .pluck()
        .get(),
    ),
  });
  const before = state();
  assert.ok(before.draft);
  const preview = (await bda('post', email + '/preview', msg).expect(200)).body;
  assert.equal(preview.sender.from_email, 'outreach@example.com');
  const response = await bda('post', url, { ...msg, addresses, reviewed: preview.reviewed });
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(
    sent.map((m) => m.to),
    Object.values(addresses),
  );
  for (const m of sent) {
    assert.equal(m.subject, '[TEST] Hello North Pumps');
    assert.match(m.text, /Hello Alex, could we help North Pumps/);
    assert.match(m.text, /Best/);
    assert.match(m.html, /Ideas for North Pumps/);
    assert.match(m.html, /Best/);
    assert.equal(m.replyTo, 'outreach@example.com');
    assert.equal(m.bcc, undefined);
    assert.equal(m.unsubscribeUrl, undefined);
    assert.doesNotMatch(m.html, /\/e\/o\/|\/e\/c\/|\{\{/);
    assert.equal(m.plainTextOnly, preview.first_email_rules.first_email_plain_text);
  }
  assert.deepEqual(state(), before);
  assert.deepEqual((await bda('get', email + '/draft')).body.test_addresses, addresses);
  assert.deepEqual((await admin('get', email + '/draft')).body.test_addresses, {});
  await bda('get', log).expect(403);
  const [record] = (await admin('get', log).expect(200)).body;
  assert.equal(record.account_id, bdaId);
  assert.equal(record.lead_id, lead.id);
  assert.equal(record.mailbox_id, mailboxId);
  assert.equal(record.draft_hash, preview.reviewed);
  assert.deepEqual(JSON.parse(record.addresses_json), addresses);
  assert.deepEqual(JSON.parse(record.results_json), response.body.results);
  assert.equal(record.started_at, getNow());
});

test('refuses invalid, additional or company recipients, missing fields and stale previews before SMTP', async (t) => {
  const { db, admin, lead, proj, sent, url, msg, addresses } = await fixture(t);
  db.prepare(
    "INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role_category,email,source_url,evidence,created_at,created_by) VALUES (?,?,'Jane','jane','other','jane@example.com','','',?,'Manager')",
  ).run(proj.id, lead.id, new Date().toISOString());
  for (const invalid of [
    {},
    { other: ' ' },
    { other: 'broken' },
    { other: 'a@example.com,b@example.com' },
    { gmail: 'x@example.com', yahoo: 'X@example.com' },
    { ...addresses, fifth: 'more@example.com' },
    { ...addresses, yahoo: lead.contact_email.toUpperCase() },
    { ...addresses, other: 'Jane@example.com' },
  ])
    await admin('post', url, { ...msg, addresses: invalid }).expect(400);
  for (const extra of [
    { bcc: 'other@example.com' },
    { clear_draft: true },
    { funnel_id: 123 },
    { subject: 'Missing {{unknown_field}}' },
  ])
    await admin('post', url, { ...msg, addresses, ...extra }).expect(400);
  await admin('post', url, { ...msg, addresses, reviewed: 'a'.repeat(64) }).expect(409);
  assert.equal(sent.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM email_test_sends').pluck().get(), 0);
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

function storeCompanyAddresses({ db }: Fixture, p: number, l: number) {
  db.prepare(
    `UPDATE leads SET contact_email='Person+old@direct.example',
    company_email='Person+old@office.example', website='https://uk.shop.pumps.co.uk'
    WHERE project_id=? AND id=?`,
  ).run(p, l);
  db.prepare(
    `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role_category,email,source_url,evidence,created_at,created_by)
    VALUES (?,?,'Jane','jane','other','Person+old@contact.example','','','','Manager')`,
  ).run(p, l);
  db.prepare(
    `INSERT INTO lead_website_emails(project_id,lead_id,email,found_at)
    VALUES (?,?,'Person+old@found.example','')`,
  ).run(p, l);
  db.prepare(
    `INSERT INTO address_confirmations(project_id,lead_id,email,confirmed_at,confirmed_by,note)
    VALUES (?,?,'Person+old@proof.example','',1,'Verified')`,
  ).run(p, l);
  db.prepare(
    `INSERT INTO incoming_messages(project_id,lead_id,account_key,uid_validity,uid,
    internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,created_at)
    VALUES (?,?,'a','b',1,'','[]','Person+old@incoming.example','','','','','','')`,
  ).run(p, l);
  db.prepare(
    `INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
    VALUES (?,?,' Person+old@sent.example ','','','SENT','Manager','')`,
  ).run(p, l);
}

const sources = ['direct', 'office', 'contact', 'found', 'proof', 'incoming', 'sent'];

test('existing test address indexes are replaced once on upgrade', async (t) => {
  const { db } = await fixture(t);
  db.exec(`DROP INDEX test_address_v2_leads_contact_email;
    CREATE INDEX test_address_leads_contact_email ON leads(lower(trim(contact_email)))`);
  installTestAddressIndexes(db);
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name GLOB 'test_address_*'")
    .pluck()
    .all();
  assert.equal(indexes.length, 9);
  assert.ok(indexes.every((name) => String(name).startsWith('test_address_v2_')));
  const version = db.pragma('schema_version', { simple: true });
  installTestAddressIndexes(db);
  assert.equal(db.pragma('schema_version', { simple: true }), version);
});

test('all workspace and per-company test address probes use indexed searches', async (t) => {
  const { db, proj, lead } = await fixture(t);
  for (const sql of [knownTestAddressSql, blockedTestAddressSql, companyAddressesSql]) {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(
        sql === companyAddressesSql ? { p: proj.id, l: lead.id } : { address: 'one@example.com' },
      ) as { detail: string }[];
    const steps = plan.map((row) => row.detail).join('\n');
    assert.doesNotMatch(steps, /SCAN /);
    assert.equal(steps.match(/SEARCH /g)?.length, sql === blockedTestAddressSql ? 2 : 7, steps);
  }
});

test('test addresses cannot match aliases in any project, even one the sender cannot read', async (t) => {
  const f = await fixture(t);
  const { admin, bda, db, url, msg, sent } = f;
  const other = (await admin('post', '/projects', { name: 'Private project' }).expect(201)).body;
  const company = (
    await admin('post', '/projects/' + other.id + '/leads', { name: 'Private company' }).expect(201)
  ).body;
  storeCompanyAddresses(f, other.id, company.id);
  db.prepare(
    'INSERT INTO lead_website_emails(project_id,lead_id,email,found_at) VALUES (?,?,?,?)',
  ).run(other.id, company.id, ' Pri.vate.User+old@GoogleMail.com ', '');
  const alias = await bda('post', url, {
    ...msg,
    addresses: { gmail: 'privateu.ser+new@gmail.com' },
  }).expect(400);
  assert.match(alias.body.error, /company address/);
  assert.doesNotMatch(alias.text, /Private project|Private company/);
  for (const source of sources) {
    for (const local of ['person', 'PERSON+new']) {
      const other = local + '@' + source + '.example';
      const res = await bda('post', url, {
        ...msg,
        addresses: { gmail: 'safe@gmail.com', other },
      }).expect(400);
      assert.match(res.body.error, /company address/);
      assert.doesNotMatch(res.text, /Private project|Private company/);
    }
  }
  assert.equal(sent.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM email_test_sends').pluck().get(), 0);
  await bda('post', url, { ...msg, addresses: { other: 'someone@direct.example' } }).expect(200);
});

test('block company domains and draft aliases, allowing unrelated free-mail addresses', async (t) => {
  const f = await fixture(t);
  const { admin, db, proj, lead, url, msg, sent } = f;
  storeCompanyAddresses(f, proj.id, lead.id);
  const draft = { ...msg, to: 'recipient+old@gmail.com', html: '<p>Hello there</p>' };
  for (const other of [
    ...sources.map((s) => 'another@' + s + '.example'),
    'test@pumps.co.uk',
    'test@billing.pumps.co.uk',
    'RECIPIENT+new@gmail.com',
    'Re.cipi.ent+new@GoogleMail.com',
  ]) {
    const res = await admin('post', url, { ...draft, addresses: { other } }).expect(400);
    assert.match(res.body.error, /company address/);
  }
  for (const domain of [
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'live.com',
    'yahoo.com',
    'icloud.com',
    'me.com',
    'aol.com',
    'proton.me',
    'protonmail.com',
    'yahoo.co.uk',
  ]) {
    db.prepare(
      'INSERT INTO lead_website_emails(project_id,lead_id,email,found_at) VALUES (?,?,?,?)',
    ).run(proj.id, lead.id, 'person@' + domain, '');
    await admin('post', url, { ...draft, addresses: { other: 'PERSON+tag@' + domain } }).expect(
      400,
    );
  }
  assert.equal(sent.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM email_test_sends').pluck().get(), 0);
  const distinct = 'per.son+tag@outlook.com';
  await admin('post', url, { ...draft, addresses: { outlook: distinct } }).expect(200);
  assert.equal(sent[0].to, distinct);
  await admin('post', url, {
    ...draft,
    addresses: {
      gmail: 'other@gmail.com',
      outlook: 'other@outlook.com',
      yahoo: 'other@yahoo.co.uk',
      other: 'other@proton.me',
    },
  }).expect(200);
});

test('new company domains and workspace addresses are checked again at transport', async (t) => {
  const { db, admin, proj, lead, url, msg, hooks, sent, createQualifiedLead } = await fixture(t);
  const second = await createQualifiedLead('Second');
  for (const [id, stored] of [
    [lead.id, 'other@new.example'],
    [second.id, 'tester+old@new.example'],
  ] as const) {
    hooks.before = async () => {
      db.prepare(
        'INSERT INTO lead_website_emails(project_id,lead_id,email,found_at) VALUES (?,?,?,?)',
      ).run(proj.id, id, stored, '');
    };
    await admin('post', url, { ...msg, addresses: { other: 'tester+new@new.example' } }).expect(
      400,
    );
    db.prepare('DELETE FROM lead_website_emails WHERE project_id=? AND lead_id=? AND email=?').run(
      proj.id,
      id,
      stored,
    );
  }
  assert.equal(sent.length, 0);
});

test('suppressions and standalone bounces block aliases before reservation and before SMTP', async (t) => {
  const { db, admin, url, msg, hooks, sent } = await fixture(t);
  for (const [i, sql] of [
    "INSERT INTO email_suppressions(recipient,reason,created_at) VALUES (?,'Opted out','')",
    "INSERT INTO email_bounces(recipient,source,created_at) VALUES (?,'DSN','')",
  ].entries()) {
    const body = { ...msg, addresses: { other: 'B.LOCKED' + i + '+new@googlemail.com' } };
    hooks.before = async () => {
      db.prepare(sql).run('block.ed' + i + '+old@gmail.com');
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await admin('post', url, body).expect(409);
      assert.match(res.body.error, /suppressed|bounced/);
      assert.equal(db.prepare('SELECT count(*) FROM email_test_sends').pluck().get(), i + 1);
    }
  }
  assert.equal(sent.length, 0);
});

function secondMailbox({ db, proj, mailboxId }: Fixture) {
  return db
    .prepare(
      `INSERT INTO mailboxes(project_id,brand_id,from_email,smtp_host,smtp_password,created_at,created_by)
    SELECT project_id,brand_id,'second@example.org',smtp_host,smtp_password,'','Manager'
    FROM mailboxes WHERE project_id=? AND id=?`,
    )
    .run(proj.id, mailboxId).lastInsertRowid;
}

test('a failing sibling inbox stops the batch with 409 and logs only remaining slots as refused', async (t) => {
  const f = await fixture(t);
  const { db, proj, admin, url, msg, hooks, sent, addresses, log } = f;
  const sibling = secondMailbox(f);
  let attempts = 0;
  hooks.before = async () => {
    if (++attempts === 2)
      db.prepare(
        "UPDATE mailboxes SET imap_enabled=1,imap_last_error='offline' WHERE project_id=? AND id=?",
      ).run(proj.id, sibling);
  };
  for (let i = 0; i < 2; i++) {
    const res = await admin('post', url, { ...msg, addresses }).expect(409);
    assert.match(res.body.error, /inbox.*failing/i);
    if (i === 0) assert.match(res.body.error, /^Sent to Gmail\. Outlook was refused: /);
    else assert.doesNotMatch(res.body.error, /Sent to/);
  }
  assert.equal(attempts, 2);
  assert.deepEqual(
    sent.map((m) => m.to),
    [addresses.gmail],
  );
  const records = (await admin('get', log).expect(200)).body;
  assert.equal(records.length, 1);
  assert.deepEqual(JSON.parse(records[0].results_json), {
    gmail: 'sent',
    outlook: 'refused',
    yahoo: 'refused',
    other: 'refused',
  });
});

test('a permanent test rejection reports the failed address without suppressing it', async (t) => {
  const { admin, db, hooks, url, msg, addresses, log } = await fixture(t);
  hooks.before = async () => {
    throw new RecipientRejected(addresses.gmail, 550);
  };
  const res = await admin('post', url, { ...msg, addresses: { gmail: addresses.gmail } }).expect(
    422,
  );
  assert.match(res.body.error, /mail server rejected this test address.*nothing was suppressed/i);
  assert.doesNotMatch(res.text, /will not be emailed again|one@example.com/i);
  for (const table of ['email_suppressions', 'email_bounces'])
    assert.equal(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0);
  const [record] = (await admin('get', log).expect(200)).body;
  assert.deepEqual(JSON.parse(record.results_json), { gmail: 'refused' });
});

test('a late rejection identifies sent and unconfirmed copies without exposing SMTP errors', async (t) => {
  const { admin, hooks, url, msg, addresses, sent } = await fixture(t);
  hooks.before = async () => {
    if (sent.length === 3) throw new RecipientRejected(addresses.other, 550);
  };
  hooks.accepted = async () => {
    if (sent.length === 2) throw new Error('private transport error');
  };
  const res = await admin('post', url, { ...msg, addresses }).expect(422);
  assert.match(res.body.error, /^Sent to Gmail, Yahoo\. Delivery unconfirmed for Outlook\./);
  assert.match(res.body.error, /Other was refused: The mail server rejected this test address\./);
  assert.doesNotMatch(res.text, /private transport error|will not be emailed again/i);
  assert.equal(sent.length, 3);
});

test('rotation keeps the chosen mailbox but a change to its configuration stops delivery', async (t) => {
  const f = await fixture(t);
  const { db, proj, lead, mailboxId, bda, url, msg, hooks, sent, getNow, admin, log } = f;
  const sibling = secondMailbox(f);
  const body = { ...msg, addresses: { other: 'tester@example.com' } };
  hooks.before = async () => {
    db.prepare(
      `INSERT INTO email_deliveries(delivery_key,project_id,lead_id,mailbox_id,recipient,status,started_at)
      VALUES ('rotation',?,?,?,'elsewhere@example.org','SENT',?)`,
    ).run(proj.id, lead.id, mailboxId, getNow());
  };
  await bda('post', url, body).expect(200);
  assert.equal((await admin('get', log)).body[0].mailbox_id, mailboxId);
  hooks.before = async () => {
    db.prepare("UPDATE mailboxes SET signature='Changed' WHERE project_id=? AND id=?").run(
      proj.id,
      sibling,
    );
  };
  const res = await bda('post', url, body).expect(409);
  assert.match(res.body.error, /mailbox changed/i);
  assert.equal(sent.length, 1);
});

test('Sales, View as, missing CSRF, missing mailbox and a locked company are refused', async (t) => {
  const { sales, admin, bdaId, sent, db, proj, url, msg, addresses, log, project } =
    await fixture(t);
  const body = { ...msg, addresses };
  await sales('post', url, body).expect(403);
  await sales('get', log).expect(403);
  await admin('post', url, body).unset('X-CSRF-Token').expect(403);
  await admin('post', '/admin/view-as', { account_id: bdaId }).expect(200);
  await admin('post', url, body).expect(403);
  await admin('get', log).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  const locked = (await admin('post', project + '/leads', { name: 'Not checked yet' }).expect(201))
    .body;
  await admin('post', project + '/leads/' + locked.id + '/email/test', body).expect(409);
  db.prepare('DELETE FROM mailboxes WHERE project_id=?').run(proj.id);
  const res = await admin('post', url, body).expect(409);
  assert.match(res.body.error, /no mailbox/i);
  assert.equal(sent.length, 0);
});

test('the rolling hourly quota counts requests across drafts, independent per user', async (t) => {
  const { admin, bda, project, createQualifiedLead, url, msg, setNow, getNow, sent } =
    await fixture(t);
  const body = { ...msg, addresses: { gmail: 'tester@example.com' } };
  for (let i = 0; i < 10; i++) await admin('post', url, body).expect(200);
  const second = await createQualifiedLead('Other Pumps');
  await admin('post', project + '/leads/' + second.id + '/email/test', {
    ...body,
    to: second.contact_email,
  }).expect(429);
  await bda('post', url, body).expect(200);
  setNow(getNow() + 3_600_000);
  await admin('post', url, body).expect(200);
  assert.equal(sent.length, 12);
});

test('partial failures stay separate, safe and never retried, access is rechecked before delivery', async (t) => {
  const { admin, bda, bdaId, db, hooks, url, msg, log, sent } = await fixture(t);
  const body = { ...msg, addresses: { gmail: 'a@example.com', other: 'b@example.com' } };
  hooks.accepted = async () => {
    if (sent.length === 1) throw new Error('private transport error');
  };
  const res = await bda('post', url, body).expect(200);
  assert.deepEqual(res.body.results, { gmail: 'unconfirmed', other: 'sent' });
  assert.doesNotMatch((await admin('get', log)).text, /private transport error/);
  hooks.before = async () => {
    db.prepare('DELETE FROM project_members WHERE account_id=?').run(bdaId);
  };
  await bda('post', url, body).expect(404);
  const [record] = (await admin('get', log)).body;
  assert.deepEqual(JSON.parse(record.results_json), { gmail: 'refused', other: 'refused' });
  assert.equal(sent.length, 2);
});

test('a test and a regular submission share HTML, sender, signature and merge values', async (t) => {
  const { admin, db, proj, email, url, msg, sent } = await fixture(t);
  db.prepare('UPDATE projects SET first_email_plain_text=0 WHERE id=?').run(proj.id);
  const rich = {
    ...msg,
    html: '<p>Hello <strong>{{contact_first_name}}</strong>, could we help {{company}}?</p>',
  };
  const preview = (await admin('post', email + '/preview', rich).expect(200)).body;
  const request = { ...rich, reviewed: preview.reviewed };
  await admin('post', url, { ...request, addresses: { other: 'tester@example.com' } }).expect(200);
  const real = await admin('post', email, request);
  assert.equal(real.status, 201, real.text);
  const [copy, regular] = sent;
  assert.equal(copy.subject, '[TEST] ' + regular.subject);
  assert.equal(copy.plainTextOnly, false);
  assert.equal(copy.replyTo, regular.replyTo);
  assert.equal(
    copy.text.split('Unsubscribe:')[0].split('Reply with')[0],
    regular.text.split('Unsubscribe:')[0],
  );
  const beforeOptOut = (html: string) => html.split(' &lt;outreach@example.com&gt;')[0];
  assert.match(copy.html, /<strong>Alex<\/strong>/);
  assert.equal(beforeOptOut(copy.html), beforeOptOut(regular.html));
  assert.equal(regular.to, msg.to);
  assert.equal(regular.bcc, 'copy@example.com');
  assert.ok(regular.unsubscribeUrl);
});
