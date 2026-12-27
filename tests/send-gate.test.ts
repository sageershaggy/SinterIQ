import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmAddress, createFixture, previewMessage } from './send-gate-fixture';
import { addressProof, approvalReason } from '../server/send-gate';
import { recordGeneration } from '../server/draft-review';
import { eraseWebsiteEmails } from '../server/website-emails';
import { defaultSendLaterSlot } from '../shared/send-later';
import { groupReviews } from '../shared/email';
import { getLead, getProject } from '../server/lead-query';
import { outreachAddresses } from '../server/outreach-address';
import { createApp } from '../server/app';
import type { User } from '../shared/types';

test('group scheduling needs each current recipient preview approved separately', () => {
  const people = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const previews = ['a', 'b', 'c'].map((reviewed) => ({ reviewed }));
  const approved = { 1: 'a', 2: 'b', 3: 'c' };
  assert.equal(groupReviews(people, previews, { 1: 'a' }), null);
  assert.equal(groupReviews(people, previews.slice(0, 2), approved), null);
  assert.deepEqual(groupReviews(people, previews, approved), ['a', 'b', 'c']);
  previews[1].reviewed = 'updated';
  assert.equal(groupReviews(people, previews, approved), null);
  assert.deepEqual(groupReviews(people, previews, { ...approved, 2: 'updated' }), ['a', 'updated', 'c']);
});

test('the upgraded database reopens with approvals and pending mail intact', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { gate, mail, p, id, doc } = await company(fx, 'Reopen');
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  await fx.bda('post', gate, { action: 'country', checked: true, country: 'Germany' }).expect(200);
  await fx.bda('post', mail + '/schedule', { ...doc, scheduled_for: slot.iso }).expect(201);
  fx.db.close();
  const reopened = createApp({
    dataDir: fx.dir,
    runJobs: false,
    mailDomain: async () => 'unknown',
    sendMail: async () => {
      assert.fail('Unexpected send');
    },
  });
  try {
    assert.ok(
      reopened.db
        .prepare(
          'SELECT 1 FROM leads WHERE project_id=? AND id=? AND country_checked_at IS NOT NULL',
        )
        .get(p, id),
    );
    assert.ok(
      reopened.db
        .prepare('SELECT 1 FROM address_confirmations WHERE project_id=? AND lead_id=? AND email=?')
        .get(p, id, doc.to),
    );
    assert.ok(
      reopened.db
        .prepare(
          "SELECT 1 FROM scheduled_emails WHERE project_id=? AND lead_id=? AND delivery_approval IS NOT NULL AND status='SCHEDULED'",
        )
        .get(p, id),
    );
  } finally {
    reopened.db.close();
  }
});

type Fixture = Awaited<ReturnType<typeof createFixture>>;
const body = { subject: 'A quick question', html: '<p>Could we talk about pumps?</p>' };
async function company(fx: Fixture, name: string) {
  const lead = await fx.createQualifiedLead(name);
  const id = lead.id,
    p = fx.proj.id;
  const base = '/projects/' + p + '/leads/' + id;
  const gate = base + '/send-gate',
    mail = base + '/email';
  const doc = { ...body, to: lead.contact_email };
  const load = () => getLead(fx.db, getProject(fx.db, p), id);
  const unconfirm = () =>
    fx.db.prepare('DELETE FROM address_confirmations WHERE project_id=? AND lead_id=?').run(p, id);
  const uncertain = () =>
    Number(
      fx.db
        .prepare(
          "INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at) VALUES(hex(randomblob(12)),?,?,?,'UNKNOWN',?)",
        )
        .run(p, id, 'other@company.example', fx.getNow()).lastInsertRowid,
    );
  return { lead, id, p, base, gate, mail, doc, load, unconfirm, uncertain };
}

test('market aliases, country check reset, score defaults, Manager-only decisions, address evidence and Sales', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { admin, bda, db, sales } = fx;
  const { lead, id, p, gate, mail, doc, load, unconfirm, uncertain } = await company(fx, 'Market');

  const settings = {
    name: fx.proj.name,
    revision: fx.proj.revision,
    website: '',
    description: '',
    market_countries: ['UAE'],
  };
  await bda('put', '/projects/' + p, settings).expect(403);
  await admin('put', '/projects/' + p, settings).expect(200);
  const refuse = async (pattern: RegExp) => {
    const preview = await bda('post', mail + '/preview', doc).expect(200);
    const refused = await bda('post', mail, doc).expect(409);
    assert.match(refused.body.error, pattern);
    assert.equal(preview.body.guard_problems[0].message, refused.body.error);
  };
  await refuse(/market/);
  const check = { action: 'country', checked: true, country: 'United Arab Emirates' };
  await bda('post', gate, check).expect(409);
  db.prepare("UPDATE leads SET country='United Arab Emirates' WHERE project_id=? AND id=?").run(
    p,
    id,
  );
  await refuse(/Country checked/);
  await sales('post', gate, check).expect(403);
  await sales('post', mail, doc).expect(403);
  await bda('post', gate, check).expect(200);
  assert.ok(load().country_checked_at);
  db.prepare('UPDATE leads SET score=69 WHERE project_id=? AND id=?').run(p, id);
  await refuse(/70/);
  await admin('put', '/settings/qualification', { qualify_threshold: 69 }).expect(200);
  unconfirm();
  await refuse(/Confirm this address/);
  assert.equal(outreachAddresses(db, load()).target, null);
  db.prepare(
    "UPDATE leads SET country='France',website='https://company.example',website_key='company.example',score=1 WHERE project_id=? AND id=?",
  ).run(p, id);
  assert.equal(load().country_checked_at, null);
  const exception = { action: 'exception', enabled: true, note: 'Requested by account sponsor' };
  await bda('post', gate, exception).expect(403);
  await admin('post', gate, { ...exception, note: ' ' }).expect(400);
  await admin('post', gate, exception).expect(200);
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM audit_events WHERE project_id=? AND action='send_gate.exception' AND detail LIKE ?",
      )
      .get(p, '%' + exception.note),
  );
  await refuse(/Confirm this address/);
  const page = db.prepare(
    'INSERT OR REPLACE INTO lead_website_emails(project_id,lead_id,email,source_url,found_at) VALUES(?,?,?,?,?)',
  );
  // The extractor intentionally drops reserved .example addresses.
  const published = 'alex@company-pumps.de';
  db.prepare('UPDATE leads SET contact_email=? WHERE project_id=? AND id=?').run(published, p, id);
  for (const site of ['other.example', 'company.example']) {
    page.run(p, id, published, 'https://' + site, new Date().toISOString());
    assert.equal(outreachAddresses(db, load()).target, null);
  }
  db.prepare('UPDATE leads SET contact_email=? WHERE project_id=? AND id=?').run(doc.to, p, id);
  await refuse(/Confirm this address/);
  const proof = { action: 'address', email: lead.contact_email, note: 'Confirmed by phone' };
  await bda('post', gate, { ...proof, note: '  ' }).expect(400);
  await bda('post', gate, proof).expect(200);
  assert.equal(outreachAddresses(db, load()).target, null);
  await refuse(/Company check/);
  confirmAddress(db, p, id, doc.to);
  assert.equal(outreachAddresses(db, load()).target?.email, doc.to);
  const resolve = {
    action: 'resolve',
    id: uncertain(),
    sent: false,
    note: 'Provider confirmed rejection',
  };
  await refuse(/uncertain/);
  await bda('post', gate, resolve).expect(403);
  await admin('post', gate, { ...resolve, note: '' }).expect(400);
  await admin('post', gate, resolve).expect(200);
  await admin('post', gate, resolve).expect(409);
  await bda('post', mail, { ...doc, subject: 'Unfinished [' }).expect(409);
  // The existing merge validator catches a dangling closing brace before dispatch.
  await bda('post', mail, { ...doc, html: '<p>Missing }</p>' }).expect(400);
  db.prepare("UPDATE workspace_profile SET footer_note='[name]' WHERE id=1").run();
  await refuse(/Fill in/);
  db.prepare("UPDATE workspace_profile SET footer_note='' WHERE id=1").run();
  await bda('post', mail, doc).expect(201);
  assert.equal(fx.sent.length, 1);
});

test('manual composer and bulk-draft sends use the same checks for the reviewed message', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, bda, admin } = fx;
  for (const bulk of [false, true]) {
    const c = await company(fx, bulk ? 'Batch' : 'Hand');
    const { p, id, mail, gate } = c;
    if (bulk)
      await bda('put', mail + '/draft', {
        ...c.doc,
        preview_text: '',
        attachment_ids: [],
        revision: 0,
      }).expect(200);
    const item = bulk
      ? (
          await bda('post', '/projects/' + p + '/email/draft-ai/batch', {
            lead_ids: [id],
            angle: 'intro',
          }).expect(200)
        ).body.drafts[0]
      : c.doc;
    const doc = { subject: item.subject, html: item.html, to: item.to };
    const preview = await bda('post', mail + '/preview', doc).expect(200);
    const send = (patch = {}) =>
      bda('post', mail, { ...doc, reviewed: preview.body.reviewed, clear_draft: bulk, ...patch });
    await send({ subject: 'Changed question' }).expect(409);
    await send({ html: '<p>Changed text</p>' }).expect(409);
    await send({ to: 'someone@example.org' }).expect(409);
    db.prepare('UPDATE projects SET market_countries=\'["Germany"]\' WHERE id=?').run(p);
    await send().expect(409);
    await bda('post', gate, { action: 'country', checked: true, country: 'Germany' }).expect(200);
    db.prepare('UPDATE leads SET score=10 WHERE project_id=? AND id=?').run(p, id);
    await send().expect(409);
    await admin('post', gate, { action: 'exception', enabled: true, note: 'Trade show' }).expect(
      200,
    );
    c.unconfirm();
    await send().expect(409);
    await bda('post', gate, { action: 'address', email: doc.to, note: 'Callback' }).expect(200);
    const delivery = c.uncertain();
    await send().expect(409);
    await admin('post', gate, {
      action: 'resolve',
      id: delivery,
      sent: false,
      note: 'Rejected before acceptance',
    }).expect(200);
    db.prepare("UPDATE workspace_profile SET footer_note='[Name]' WHERE id=1").run();
    await send().expect(409);
    db.prepare("UPDATE workspace_profile SET footer_note='' WHERE id=1").run();
    await send().expect(201);
    db.prepare("UPDATE projects SET market_countries='[]' WHERE id=?").run(p);
  }
  assert.equal(fx.sent.length, 2);
});

test('verified replies are one per incoming message, with suppression and uncertainty still enforced', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, admin, bda } = fx;
  const { p, id, mail, gate, doc, unconfirm, uncertain } = await company(fx, 'Replies');
  db.prepare('UPDATE projects SET market_countries=\'["UAE"]\' WHERE id=?').run(p);
  db.prepare('UPDATE leads SET score=NULL WHERE project_id=? AND id=?').run(p, id);
  unconfirm();
  db.prepare("UPDATE company_checks SET voided_at='today' WHERE project_id=? AND lead_id=?").run(p,id);
  for (let i = 0; i < 3; i++)
    db.prepare(
      "INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at) VALUES(?,?,?,?,'SENT',?)",
    ).run('prior' + i, p, id, doc.to, fx.getNow());
  const incoming = (n: number) =>
    Number(
      db
        .prepare(
          `INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
     from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,mailbox_id,created_at)
     VALUES ('test','a',?,?,'[]',?,'Alex','outreach@example.com','Details','Please send details.',?,?,?,?,?)`,
        )
        .run(
          n,
          '<reply' + n + '@example.org>',
          doc.to,
          new Date().toISOString(),
          p,
          id,
          fx.mailboxId,
          new Date().toISOString(),
        ).lastInsertRowid,
    );
  const reply = { ...doc, reply_to_message_id: incoming(1) };
  await bda('post', mail, doc).expect(409);
  await bda('post', mail, { ...reply, to: 'other@example.org' }).expect(400);
  await bda('post', mail, { ...reply, subject: 'Unfinished [' }).expect(409);
  const blocked = uncertain();
  await bda('post', mail, reply).expect(409);
  await admin('post', gate, {
    action: 'resolve',
    id: blocked,
    sent: true,
    note: 'Provider receipt',
  }).expect(200);
  for (const reason of ['Email bounced', 'Opt-out']) {
    db.prepare(
      'INSERT OR REPLACE INTO email_suppressions(recipient,reason,created_at) VALUES(?,?,?)',
    ).run(doc.to, reason, new Date().toISOString());
    await bda('post', mail, reply).expect(409);
  }
  db.prepare('DELETE FROM email_suppressions WHERE recipient=?').run(doc.to);
  await bda('post', mail, reply).expect(201);
  await bda('post', mail, reply).expect(409);
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  await bda('post', mail + '/schedule', {
    ...reply,
    reply_to_message_id: incoming(2),
    scheduled_for: slot.iso,
  }).expect(201);
  fx.setNow(slot.scheduled_for);
  await fx.sendLater.tick();
  assert.equal(fx.sent.length, 2);
});

test('only a verified, copied reply subject may keep a numbered tag, never a merge leftover', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, bda } = fx;
  const { p, id, mail, doc } = await company(fx, 'Tagged replies');
  const incoming = db.prepare(
    `INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
      from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,mailbox_id,created_at)
     VALUES ('test','a',1,'<order@example.org>','[]',?,'Alex','outreach@example.com',?,'Details','today',?,?,?,'today')`,
  ).run(doc.to, 'Order {{merge}}', p, id, fx.mailboxId).lastInsertRowid;
  const reply = { to: doc.to, reply_to_message_id: Number(incoming), body: 'Thanks for the details.' };
  const unfinished = { ...reply, subject: 'Re: Order {{merge}}' };
  const invalid = await bda('post', mail + '/preview', unfinished).expect(200);
  assert.ok(invalid.body.guard_problems.some((item: { severity: string }) => item.severity === 'error'));
  await bda('post', mail, { ...unfinished, reviewed: invalid.body.reviewed }).expect(400);
  db.prepare("UPDATE incoming_messages SET subject='Order [12345]' WHERE project_id=? AND lead_id=? AND id=?")
    .run(p, id, incoming);
  const tagged = { ...reply, subject: 'Re: Order [12345]' };
  await bda('post', mail, { ...tagged, subject: 'Re: Order [999]' }).expect(409);
  await bda('post', mail, { ...tagged, body: 'See the order details [12345]' }).expect(409);
  const preview = await bda('post', mail + '/preview', tagged).expect(200);
  assert.deepEqual(preview.body.guard_problems, []);
  await bda('post', mail, { ...tagged, reviewed: preview.body.reviewed }).expect(201);
  assert.equal(fx.sent[0].subject, tagged.subject);
  // Marks with words in them are common too, and the reply form cannot change the subject.
  const marked = db.prepare(
    `INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
      from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,mailbox_id,created_at)
     VALUES ('test','a',2,'<second@example.org>','[]',?,'Alex','outreach@example.com','[EXTERNAL] Pumps [Ticket ABC]','More','today',?,?,?,'today')`,
  ).run(doc.to, p, id, fx.mailboxId).lastInsertRowid;
  const answer = { ...reply, reply_to_message_id: Number(marked), subject: 'Re: [EXTERNAL] Pumps [Ticket ABC]' };
  const shown = await bda('post', mail + '/preview', answer).expect(200);
  assert.deepEqual(shown.body.guard_problems, []);
  await bda('post', mail, { ...answer, reviewed: shown.body.reviewed }).expect(201);
  assert.equal(fx.sent[1].subject, answer.subject);
});

test('old draft recipient, batch review and a last-moment change in proof', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { id, p, mail, doc, unconfirm } = await company(fx, 'Draft company');
  const { bda, db } = fx;
  await bda('put', mail + '/draft', {
    ...doc,
    preview_text: '',
    attachment_ids: [],
    revision: 0,
  }).expect(200);
  unconfirm();
  db.prepare(
    "UPDATE leads SET contact_email='new@company.example' WHERE project_id=? AND id=?",
  ).run(p, id);
  const batch = await bda('post', '/projects/' + p + '/email/draft-ai/batch', {
    lead_ids: [id],
    angle: 'intro',
  }).expect(200);
  assert.equal(batch.body.drafts[0].to, doc.to);
  await bda('post', mail, doc).expect(409);
  const next = await company(fx, 'Last check');
  fx.hooks.before = async () => {
    next.unconfirm();
  };
  await bda('post', next.mail, next.doc).expect(409);
  assert.equal(fx.sent.length, 0);
});

test('send later, contact groups, assistant and sequences check live rules and exact approval at delivery', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, admin } = fx,
    p = fx.proj.id;
  const actor = db
    .prepare('SELECT id,name,role,username FROM accounts WHERE id=?')
    .get(fx.adminId) as User;
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(p);
  const project = getProject(db, p);
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  const expected = new Map<number, RegExp>();
  const sequences: number[] = [];
  let sequencePreview = '';
  db.prepare("UPDATE workspace_profile SET footer_note='Registry 456' WHERE id=1").run();
  for (const route of ['schedule', 'group', 'assistant', 'sequence']) {
    for (const rule of ['company', 'unproven', 'stale', 'score', 'market', 'address', 'unknown', 'approval', 'footer', 'pass']) {
      const c = await company(fx, route + ' ' + rule);
      const { id, doc, mail, base } = c;
      if (route === 'sequence') {
        db.prepare(
          "UPDATE leads SET status='QUALIFIED',latest_run_id=1,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?",
        ).run(p, id);
        const f = db
          .prepare(
            "INSERT INTO funnels(project_id,name,steps_json,status,created_at,created_by) VALUES(?,?,?,'ACTIVE',?,'Manager')",
          )
          .run(
            p,
            rule,
            JSON.stringify([
              { delay_days: 0, subject: doc.subject, body: 'Could we talk about pumps?' },
            ]),
            new Date().toISOString(),
          ).lastInsertRowid;
        const path = '/projects/' + p + '/funnels/' + f + '/enrollments';
        const joined = await admin('post', path, { lead_ids: [id] });
        assert.equal(joined.status, 201, joined.text);
        const eid = db
          .prepare('SELECT id FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
          .pluck()
          .get(p, id) as number;
        const review = path + '/' + eid + '/approve';
        const trace = rule === 'pass' ? t.mock.method(db, 'prepare') : undefined;
        const preview = await admin('post', review, {}).expect(200);
        await admin('post', review, { approval: preview.body.approval }).expect(200);
        if (trace) {
          const sql = trace.mock.calls.map((call) => String(call.arguments[0]));
          trace.mock.restore();
          assert.doesNotMatch(sql.join('\n'), /preserved_lead_count|qualified_count/i);
          sequencePreview = preview.body.text;
          assert.match(sequencePreview, /Could we talk about pumps\?\n\nBest\n/);
          assert.match(sequencePreview, /Registry 456\nOutreach Team <outreach@example.com>\nUnsubscribe:/);
        }
        db.prepare('UPDATE funnel_enrollments SET next_send_at=? WHERE project_id=? AND id=?').run(
          slot.scheduled_for,
          p,
          eid,
        );
        sequences.push(id);
      } else if (route === 'assistant') {
        const message = { body: 'Could we talk about pumps?', subject: doc.subject };
        const preview = fx.sendLater.previewEmail(project, c.load(), actor, message);
        fx.sendLater.scheduleEmail(
          project,
          c.load(),
          actor,
          { ...message, to: doc.to, scheduled_for: slot.iso },
          preview.senderHash,
        );
      } else {
        let contacts;
        if (route === 'group') {
          const person = await admin('post', base + '/contacts', {
            name: 'Alex Weber',
            role: 'Director',
            email: doc.to,
          }).expect(201);
          contacts = [{ id: person.body.contact.id, email: doc.to }];
        }
        const scheduled = await admin('post', mail + '/schedule', {
          ...doc,
          contacts,
          scheduled_for: slot.iso,
        });
        assert.equal(scheduled.status, 201, scheduled.text);
      }
      if (rule === 'company')
        db.prepare("UPDATE company_checks SET checked_at=datetime('now','-31 days') WHERE project_id=? AND lead_id=?").run(p,id);
      if (rule === 'unproven')
        db.prepare("UPDATE company_checks SET recipients_json='[]' WHERE project_id=? AND lead_id=?").run(p,id);
      if (rule === 'stale')
        db.prepare('UPDATE leads SET qualified_revision=NULL WHERE project_id=? AND id=?').run(p,id);
      if (rule === 'score')
        db.prepare('UPDATE leads SET score=34 WHERE project_id=? AND id=?').run(p, id);
      if (rule === 'address') c.unconfirm();
      if (rule === 'unknown') c.uncertain();
      if (rule === 'approval') {
        if (route === 'sequence')
          db.prepare(
            "UPDATE funnels SET steps_json=json_set(steps_json,'$[0].subject','Changed') WHERE project_id=? AND name=?",
          ).run(p, rule);
        else
          db.prepare(
            "UPDATE scheduled_emails SET subject='Changed' WHERE project_id=? AND lead_id=?",
          ).run(p, id);
      }
      if (rule !== 'market')
        await admin('post', c.gate, {
          action: 'country',
          country: 'Germany',
          checked: true,
        }).expect(200);
      if (rule !== 'pass')
        expected.set(
          id,
          (
            {
              company: /company check/i,
              unproven: /Confirm this address/,
              stale: /score|stale|qualif|check/i,
              score: /score/,
              market: /Country checked/,
              address: /Confirm this address/,
              unknown: /uncertain/,
              approval: /approve/,
              footer: /Fill in/,
            } as Record<string, RegExp>
          )[rule],
        );

    }
  }
  db.prepare('UPDATE projects SET market_countries=\'["Germany"]\' WHERE id=?').run(p);
  db.prepare(
    "UPDATE scheduled_emails SET scheduled_for=scheduled_for+60000 WHERE lead_id IN (SELECT id FROM leads WHERE project_id=? AND name LIKE '% footer')",
  ).run(p);
  fx.setNow(slot.scheduled_for);
  await fx.sendLater.tick();
  db.prepare("UPDATE workspace_profile SET footer_note='[name]' WHERE id=1").run();
  fx.setNow(slot.scheduled_for + 60000);
  await fx.sendLater.tick();
  db.prepare("UPDATE workspace_profile SET footer_note='Registry 456' WHERE id=1").run();
  for (const id of sequences) {
    fx.setNow(fx.getNow() + 61000);
    if (expected.get(id)?.source === 'Fill in')
      db.prepare("UPDATE workspace_profile SET footer_note='[name]' WHERE id=1").run();
    await fx.funnels.tick(fx.getNow());
    db.prepare("UPDATE workspace_profile SET footer_note='Registry 456' WHERE id=1").run();
  }
  for (const [id, reason] of expected) {
    const row = db
      .prepare(
        'SELECT blocked_reason reason,status FROM scheduled_emails WHERE project_id=? AND lead_id=? UNION ALL SELECT reason,status FROM funnel_enrollments WHERE project_id=? AND lead_id=?',
      )
      .get(p, id, p, id) as { status: string; reason: string };
    assert.equal(row.status, 'BLOCKED', JSON.stringify({ id, row, reason: String(reason) }));
    assert.match(row.reason, reason);
  }
  assert.equal(fx.sent.length, 4);
  const delivered = fx.sent[3];
  assert.equal(sequencePreview, delivered.text.replace(/\/unsubscribe\/[^\s]+$/, '/unsubscribe/…'));
});

test('review binds plain and rich content, preheader, signature and workspace footer', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, bda } = fx;
  const { p, mail, doc } = await company(fx, 'Review');
  const plain = {
    to: doc.to,
    subject: doc.subject,
    body: 'A short question for {{company}}.',
    preview_text: 'For {{company}}',
  };
  for (const message of [
    plain,
    { ...doc, subject: '{{company}}' },
    { ...doc, preview_text: '{{company}}' },
    { ...doc, html: '<p>Hello {{company}}</p>' },
  ]) {
    assert.equal((await bda('post', mail, message).expect(409)).body.error, approvalReason);
  }
  const [reviewed] = await previewMessage(bda, mail, plain);
  await bda('post', mail, { ...plain, reviewed, body: 'Changed message for {{company}}.' }).expect(
    409,
  );
  await bda('post', mail, { ...plain, reviewed, preview_text: 'Different' }).expect(409);
  db.prepare("UPDATE workspace_profile SET footer_note='New office address' WHERE id=1").run();
  await bda('post', mail, { ...plain, reviewed }).expect(409);
  db.prepare("UPDATE workspace_profile SET footer_note='' WHERE id=1").run();
  await bda('post', mail, { ...plain, reviewed }).expect(201);
  fx.setNow(fx.getNow() + 86_400_000);
  const rich = { ...doc, html: '<p>Could we discuss <strong>{{company}}</strong>?</p>' };
  const [prior] = await previewMessage(bda, mail, rich);
  db.prepare("UPDATE mailboxes SET signature='Best wishes' WHERE project_id=? AND id=?").run(
    p,
    fx.mailboxId,
  );
  await bda('post', mail, { ...rich, reviewed: prior }).expect(409);
  await bda('post', mail, { ...rich, reviewed: (await previewMessage(bda, mail, rich))[0] }).expect(
    201,
  );
  fx.setNow(fx.getNow() + 86_400_000);
  const image = db
    .prepare(
      `INSERT INTO email_files(project_id,kind,filename,content_type,size,sha256,data,width,height,account_id,created_by,created_at)
    VALUES(?,'image','pump.png','image/png',3,'hash',x'010203',24,24,?,'QA','today')`,
    )
    .run(p, fx.bdaId).lastInsertRowid;
  const html =
    '<blockquote><blockquote>Original</blockquote></blockquote>' +
    '<p><a href="https://example.org/?tags[]=x">Our plans</a> for &gt; 20 staff. &lt;3</p>' +
    '<p>[https://example.org/page] &lt;https://example.org/next&gt;</p>' +
    '<img src="/api/projects/' +
    p +
    '/email/files/' +
    image +
    '" alt="R&amp;D">';
  const preview = (await bda('post', mail + '/preview', { ...doc, html }).expect(200)).body;
  assert.deepEqual(preview.guard_problems, []);
  const invalid = await bda('post', mail, { ...doc, html: html.replace('R&amp;D', '[missing]') });
  assert.match(invalid.body.error, /bracket|placeholder|Fill in/);
  await bda('post', mail, { ...doc, html, reviewed: preview.reviewed }).expect(201);
  assert.equal(fx.sent.length, 3);
  assert.match(fx.sent[2].html, /cid:file-/);
});

test('personalized schedules and Manager edits use the original sender review, generated copy requires review', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { admin, bda, db } = fx;
  const { p, id, base, mail, doc } = await company(fx, 'Manager edit');
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  const person = await admin('post', base + '/contacts', {
    name: 'Alex Weber',
    role: 'Director',
    email: doc.to,
  }).expect(201);
  const scheduled = { ...doc, subject: 'Hello {{company}}', scheduled_for: slot.iso };
  for (const contacts of [undefined, [{ id: person.body.contact.id, email: doc.to }]]) {
    const res = await bda('post', mail + '/schedule', { ...scheduled, contacts }).expect(409);
    assert.equal(res.body.error, approvalReason);
  }
  await admin('post', '/projects/' + p + '/mailboxes', {
    brand_id: fx.brand1.id,
    owner_id: fx.adminId,
    host: '8.8.8.8',
    port: 587,
    secure: false,
    username: 'manager@example.com',
    password: 'fixture-password',
    from_name: 'Manager Mail',
    from_email: 'manager@example.com',
    copy_to: 'copy@example.com',
    signature: 'Manager signature',
  }).expect(201);
  const queued = await bda('post', mail + '/schedule', {
    ...scheduled,
    reviewed: await previewMessage(bda, mail, scheduled),
  }).expect(201);
  const path = '/projects/' + p + '/outbox/' + queued.body.id;
  const edit = { subject: 'Follow up from {{sender_name}}' };
  assert.equal((await admin('put', path, edit).expect(409)).body.error, approvalReason);
  const { body: preview } = await admin('put', path, { ...edit, preview_only: true }).expect(200);
  assert.equal(preview.subject, 'Follow up from Outreach Team');
  await admin('put', path, { ...edit, reviewed: preview.reviewed }).expect(200);
  fx.setNow(slot.scheduled_for);
  await fx.sendLater.tick();
  assert.equal(fx.sent[0].subject, preview.subject);
  recordGeneration(db, p, id, fx.bdaId, 'improve', doc, {
    removed_banned_phrases: [],
    flagged_numbers: [],
  });
  assert.equal((await bda('post', mail, doc).expect(409)).body.error, approvalReason);
});

test('Outbox accepts fresh approval after upgrade or a signature change without rewriting the body', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, bda } = fx;
  const { p, doc, mail } = await company(fx, 'Fresh approval');
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  const queued = await bda('post', mail + '/schedule', { ...doc, scheduled_for: slot.iso }).expect(201);
  const path = '/projects/' + p + '/outbox/' + queued.body.id;
  db.prepare('UPDATE scheduled_emails SET delivery_approval=NULL WHERE project_id=? AND id=?')
    .run(p, queued.body.id);
  await bda('put', path, {}).expect(409);
  const legacy = await bda('put', path, { preview_only: true }).expect(200);
  await bda('put', path, { reviewed: legacy.body.reviewed }).expect(200);
  db.prepare("UPDATE mailboxes SET signature='New signature' WHERE project_id=? AND id=?")
    .run(p, fx.mailboxId);
  await bda('put', path, { reviewed: legacy.body.reviewed }).expect(409);
  await bda('put', path, {}).expect(409);
  const fresh = await bda('put', path, { preview_only: true }).expect(200);
  assert.match(fresh.body.text, /New signature/);
  await bda('put', path, { reviewed: fresh.body.reviewed }).expect(200);
  fx.setNow(slot.scheduled_for);
  await fx.sendLater.tick();
  assert.match(fx.sent[0].text, /New signature/);
});

test('site moves, exception resets and partial erasure preserve only retained address proof', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db } = fx;
  const { p, id, load, gate, doc, unconfirm } = await company(fx, 'Identity');
  unconfirm();
  db.prepare(
    `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by,source_kind)
    VALUES(?,?,'Alex','alex','Director','management',?,'','https://new.de','Team','today','QA','website')`,
  ).run(p, id, doc.to);
  db.prepare(
    "UPDATE leads SET website='https://new.de',company_email='team@new.de' WHERE project_id=? AND id=?",
  ).run(p, id);
  assert.equal(outreachAddresses(db, load()).target, null);
  db.prepare(
    "INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at) VALUES(?,?,?,'https://old.de/contact','today')",
  ).run(p, id, doc.to);
  assert.equal(addressProof(db, load())(doc.to), null);
  db.prepare(
    "INSERT INTO website_moves(project_id,lead_id,previous,website,source_url,evidence) VALUES(?,?,'https://old.de','https://new.de','https://old.de','Moved')",
  ).run(p, id);
  assert.equal(addressProof(db, load())(doc.to), 'website');
  db.prepare('UPDATE website_moves SET kept=1 WHERE project_id=? AND lead_id=?').run(p, id);
  assert.equal(addressProof(db, load())(doc.to), null);
  for (const field of ['name', 'website', 'country']) {
    await fx
      .admin('post', gate, { action: 'exception', enabled: true, note: 'Sponsor' })
      .expect(200);
    await fx
      .bda('post', gate, { action: 'country', country: 'Germany', checked: true })
      .expect(200);
    db.prepare('UPDATE leads SET ' + field + '=? WHERE project_id=? AND id=?').run(
      field === 'name' ? ' IDENTITY ' : 'Changed',
      p,
      id,
    );
    assert.equal(Boolean(load().market_score_exception), false);
    assert.equal(Boolean(load().country_checked_at), field === 'name');
    if (field === 'name') {
      db.prepare("UPDATE leads SET name='Changed' WHERE project_id=? AND id=?").run(p,id);
      assert.equal(load().country_checked_at, null);
    }
  }
  for (const address of ['team@new.de', 'gone@new.de']) {
    confirmAddress(db, p, id, address);
    db.prepare(
      `INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at,resolved_at,resolution_note)
      VALUES(hex(randomblob(8)),?,?,?,'SENT',1,'today','Receipt')`,
    ).run(p, id, address);
  }
  eraseWebsiteEmails(db, p, id, [{ id: 42, name: 'Gone', email: 'gone@new.de' }]);
  const proof = addressProof(db, load());
  assert.equal(proof('team@new.de'), 'person');
  assert.equal(proof('gone@new.de'), null);
  assert.deepEqual(
    db
      .prepare(
        'SELECT recipient FROM email_deliveries WHERE project_id=? AND lead_id=? AND resolution_note IS NOT NULL',
      )
      .pluck()
      .all(p, id),
    ['team@new.de'],
  );
});

test('partial erasure preserves unrelated typed evidence and full erasure removes it', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db } = fx;
  const { p, id, load, base } = await company(fx, 'Typed address');
  const person = await fx.bda('post', base + '/contacts', {
    name: 'Jo Finch', role: 'Director', email: 'jo@customer.example',
  }).expect(201);
  const typed = 'procurement@customer.example';
  db.prepare('UPDATE leads SET company_email=? WHERE project_id=? AND id=?').run(typed, p, id);
  const gone = 'jo.finch@customer.example';
  // On the website, and nobody left on file explains whose it is, so erasing removes it.
  const unclear = 'k.marlow@customer.example';
  db.prepare(
    "INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at) VALUES(?,?,?,?,'today')",
  ).run(p, id, unclear, load().website);
  for (const email of [typed, gone, unclear]) {
    confirmAddress(db, p, id, email);
    db.prepare(
      `INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at,resolved_at,resolution_note)
       VALUES(hex(randomblob(8)),?,?,?,'SENT',1,'today','Receipt')`,
    ).run(p, id, email);
  }
  const note = (email: string) => db.prepare(
    'SELECT resolution_note FROM email_deliveries WHERE project_id=? AND lead_id=? AND recipient=?',
  ).pluck().get(p, id, email);
  await fx.bda('delete', base + '/contacts/' + person.body.contact.id).expect(200);
  assert.equal(addressProof(db, load())(typed), 'person');
  assert.equal(note(typed), 'Receipt');
  assert.equal(addressProof(db, load())(gone), null);
  assert.equal(note(gone), null);
  assert.equal(addressProof(db, load())(unclear), null);
  assert.equal(note(unclear), null);
  eraseWebsiteEmails(db, p, id);
  assert.equal(addressProof(db, load())(typed), null);
  assert.equal(note(typed), null);
});

test('Outbox list caches sender access and checks files without reading contents or project counts', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, bda, admin } = fx;
  const p = fx.proj.id;
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  const file = db
    .prepare(
      `INSERT INTO email_files(project_id,kind,filename,content_type,size,sha256,data,width,height,account_id,created_by,created_at)
    VALUES(?,'image','pump.png','image/png',3,'hash',x'010203',24,24,?,'QA','today')`,
    )
    .run(p, fx.bdaId).lastInsertRowid;
  for (const name of ['Outbox One', 'Outbox Two']) {
    const { mail, doc } = await company(fx, name);
    await bda('post', mail, doc).expect(201);
    const followup = {
      ...doc,
      html: '<p>Details</p><img src="/api/projects/' + p + '/email/files/' + file + '" alt="Pump">',
    };
    await bda('post', mail + '/schedule', {
      ...followup,
      reviewed: await previewMessage(bda, mail, followup),
      scheduled_for: slot.iso,
    }).expect(201);
  }
  const trace = t.mock.method(db, 'prepare');
  const list = await admin('get', '/projects/' + p + '/outbox').expect(200);
  const sql = trace.mock.calls.map((call) => String(call.arguments[0]));
  trace.mock.restore();
  assert.equal(list.body.items.length, 2);
  for (const item of list.body.items) assert.ok(!item.blocked_reason, item.blocked_reason);
  assert.equal(
    sql.filter((query) => query.includes('SELECT id,username,name,role FROM accounts')).length,
    1,
  );
  // The delivery gate checks redirect IDs, without loading page contents.
  assert.doesNotMatch(sql.join('\n'), /preserved_lead_count|html_gz|(?<!SELECT s\.id )FROM dna_sources/i);
  const files = sql.filter((query) => query.includes('FROM email_files'));
  assert.ok(files.length);
  for (const query of files)
    assert.doesNotMatch(query.replace("x'' AS data", ''), /\bdata\b|SELECT \*/i);
});
