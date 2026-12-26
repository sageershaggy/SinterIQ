import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './send-gate-fixture';
import { defaultSendLaterSlot } from '../shared/send-later';
import { getLead, getProject } from '../server/lead-query';
import { outreachAddresses } from '../server/outreach-address';
import { createApp } from '../server/app';
import type { User } from '../shared/types';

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
    "UPDATE leads SET country='France',website='https://company.example',score=1 WHERE project_id=? AND id=?",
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
    "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'website',?,?,?,?)",
  );
  // The extractor intentionally drops reserved .example addresses.
  const published = 'alex@company-pumps.de';
  db.prepare('UPDATE leads SET contact_email=? WHERE project_id=? AND id=?').run(published, p, id);
  for (const site of ['other.example', 'company.example']) {
    page.run(p, id, 'https://' + site, 'Write to ' + published, site, new Date().toISOString());
    assert.equal(
      outreachAddresses(db, load()).target?.email,
      site === 'other.example' ? undefined : published,
    );
  }
  db.prepare('UPDATE leads SET contact_email=? WHERE project_id=? AND id=?').run(doc.to, p, id);
  db.prepare('UPDATE dna_sources SET superseded_at=? WHERE project_id=? AND lead_id=?').run(
    new Date().toISOString(),
    p,
    id,
  );
  await refuse(/Confirm this address/);
  const proof = { action: 'address', email: lead.contact_email, note: 'Confirmed by phone' };
  await bda('post', gate, { ...proof, note: '  ' }).expect(400);
  await bda('post', gate, proof).expect(200);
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
  for (const route of ['schedule', 'group', 'assistant', 'sequence']) {
    for (const rule of ['score', 'market', 'address', 'unknown', 'approval', 'footer', 'pass']) {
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
        const preview = await admin('post', review, {}).expect(200);
        await admin('post', review, { approval: preview.body.approval }).expect(200);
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
              score: /score/,
              market: /Country checked/,
              address: /Confirm this address/,
              unknown: /uncertain/,
              approval: /approve/,
              footer: /Fill in/,
            } as Record<string, RegExp>
          )[rule],
        );
      if (rule === 'footer')
        db.prepare("UPDATE leads SET name='Footer' WHERE project_id=? AND id=?").run(p, id);
    }
  }
  db.prepare('UPDATE projects SET market_countries=\'["Germany"]\' WHERE id=?').run(p);
  db.prepare(
    "UPDATE scheduled_emails SET scheduled_for=scheduled_for+60000 WHERE lead_id IN (SELECT id FROM leads WHERE project_id=? AND name='Footer')",
  ).run(p);
  fx.setNow(slot.scheduled_for);
  await fx.sendLater.tick();
  db.prepare("UPDATE workspace_profile SET footer_note='[name]' WHERE id=1").run();
  fx.setNow(slot.scheduled_for + 60000);
  await fx.sendLater.tick();
  db.prepare("UPDATE workspace_profile SET footer_note='' WHERE id=1").run();
  for (const id of sequences) {
    fx.setNow(fx.getNow() + 61000);
    if (expected.get(id)?.source === 'Fill in')
      db.prepare("UPDATE workspace_profile SET footer_note='[name]' WHERE id=1").run();
    await fx.funnels.tick(fx.getNow());
    db.prepare("UPDATE workspace_profile SET footer_note='' WHERE id=1").run();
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
});
