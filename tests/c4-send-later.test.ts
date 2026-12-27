import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createFixture, previewMessage } from './send-gate-fixture';
import { mergeContext } from '../server/email-blocks';
import { recordGeneration } from '../server/draft-review';
import { renderHtmlEmail } from '../server/email-html';
import { embedSignatureLogo } from '../server/signature';
import { blankSignature } from '../shared/signature';
import { defaultSendLaterSlot, validateSendLaterTime } from '../shared/send-later';

test('defaultSendLaterSlot picks next working day 09:00 in recipient timezone and skips weekends', () => {
  // Friday 2026-12-18 11:00 UTC; Germany is UTC+1 -> next working day is Monday 2026-12-21 09:00 UTC+1 = 08:00 UTC.
  const friUtc = Date.parse('2026-12-18T11:00:00.000Z');
  const slot = defaultSendLaterSlot(friUtc, 'Germany');
  assert.equal(slot.local_date, '2026-12-21');
  assert.equal(slot.local_time, '09:00');
  assert.equal(slot.iso, '2026-12-21T08:00:00.000Z');

  // Outside working hours (Sunday or 22:00 local) rejected by validateSendLaterTime.
  const sun = validateSendLaterTime(Date.parse('2026-12-20T09:00:00.000Z'), friUtc, 'Germany');
  assert.equal(sun.ok, false);
  const lateNight = validateSendLaterTime(Date.parse('2026-12-21T21:00:00.000Z'), friUtc, 'Germany');
  assert.equal(lateNight.ok, false);
  const valid = validateSendLaterTime(slot.scheduled_for, friUtc, 'Germany');
  assert.equal(valid.ok, true);
});

test('send later: schedule, edit, reschedule, cancel, send on tick, AI draft approval gate, roles & View as', async () => {
  const fx = await createFixture();
  try {
    const lead = await fx.createQualifiedLead('Alpine Motors');
    const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');

    // Sales gets 403 on schedule & outbox.
    assert.equal(
      (
        await fx.sales('post', `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`, {
          to: lead.contact_email,
          subject: 'Hello',
          html: '<p>Short note for Alpine Motors.</p>',
          scheduled_for: slot.iso,
        })
      ).status,
      403,
    );
    assert.equal((await fx.sales('get', `/projects/${fx.proj.id}/outbox`)).status, 403);

    // Batch AI draft creates an unapproved AI draft -> cannot be scheduled until opened & approved!
    const batch = await fx.bda('post', `/projects/${fx.proj.id}/email/draft-ai/batch`, {
      lead_ids: [lead.id],
      angle: 'intro',
    });
    assert.equal(batch.status, 200, batch.text);

    const draftCheck = await fx.bda('get', `/projects/${fx.proj.id}/leads/${lead.id}/email/draft`);
    assert.equal(draftCheck.status, 200);
    assert.equal(draftCheck.body.ai_unapproved, true);

    const blockedSchedule = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: slot.iso,
      },
    );
    assert.equal(blockedSchedule.status, 409, blockedSchedule.text);
    assert.match(blockedSchedule.body.error, /approve/i);

    // Person opens & approves the AI draft.
    const approved = await approve(
      fx,
      `/projects/${fx.proj.id}/leads/${lead.id}/email`,
      draftCheck.body.saved.revision,
      200,
    );
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.ai_unapproved, false);

    // Scheduling outside working hours (Sunday) is rejected -> 400.
    const badTime = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: '2026-12-20T09:00:00.000Z',
        ai_origin: true,
        ai_approved: true,
      },
    );
    assert.equal(badTime.status, 400, badTime.text);

    const previewPath = `/projects/${fx.proj.id}/leads/${lead.id}/email`;
    // Schedule succeeds once approved!
    const scheduled = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        reviewed: await previewMessage(fx.bda, previewPath, draftCheck.body.saved.document),
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: slot.iso,
        ai_origin: true,
        ai_approved: true,
        clear_draft: true,
      },
    );
    assert.equal(scheduled.status, 201, scheduled.text);
    const schedId = scheduled.body.id as number;

    // Shows in Outbox.
    const outbox = await fx.bda('get', `/projects/${fx.proj.id}/outbox`);
    assert.equal(outbox.status, 200);
    assert.equal(outbox.body.items.length, 1);
    assert.equal(outbox.body.items[0].id, schedId);

    // Approved AI copy is immutable. Only the send time may change.
    const newTimeIso = '2026-12-17T10:00:00.000Z'; // Thu 11:00 Germany
    const edited = await fx.bda('put', `/projects/${fx.proj.id}/outbox/${schedId}`, {
      revision: scheduled.body.revision,
      scheduled_for: newTimeIso,
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.subject, 'Quick note for {{company}}');
    assert.equal(edited.body.scheduled_iso, newTimeIso);

    // View as cannot cancel or edit -> 403.
    await fx.admin('post', '/admin/view-as', { account_id: fx.bdaId });
    assert.equal(
      (await fx.admin('post', `/projects/${fx.proj.id}/outbox/${schedId}/cancel`)).status,
      403,
    );
    await fx.admin('delete', '/admin/view-as');

    // Before due time, tick sends nothing.
    await fx.sendLater.tick(Date.parse('2026-12-17T09:59:00.000Z'));
    assert.equal(fx.sent.length, 0);

    const held = '/projects/' + fx.proj.id + '/leads/' + lead.id;
    fx.db.prepare("UPDATE leads SET outreach_hold='NEEDS_REVIEW' WHERE project_id=? AND id=?").run(fx.proj.id,lead.id);
    await fx.sales('post',held+'/outreach-hold',{run_id:1,action:'keep'}).expect(403);
    await fx.bda('post',held+'/email/schedule',{}).expect(409);
    await fx.sendLater.tick(Date.parse(newTimeIso));
    assert.equal(fx.sent.length,0);
    assert.equal(fx.db.prepare('SELECT status FROM scheduled_emails WHERE project_id=? AND id=?').pluck().get(fx.proj.id,schedId),'SCHEDULED');
    fx.db.prepare('UPDATE leads SET outreach_hold=NULL WHERE project_id=? AND id=?').run(fx.proj.id,lead.id);
    // At due time, tick sends the email!
    fx.setNow(Date.parse(newTimeIso));
    await fx.sendLater.tick(Date.parse(newTimeIso));
    assert.equal(fx.sent.length, 1);
    assert.equal(fx.sent[0].subject, 'Quick note for Alpine Motors');

    // Outbox shows status SENT when queried with status=SENT.
    const sentOutbox = await fx.bda('get', `/projects/${fx.proj.id}/outbox?status=SENT`);
    assert.equal(sentOutbox.body.items.length, 1);
    assert.ok(sentOutbox.body.items[0].sent_message_id);

    // Test Cancel flow on a second lead.
    const lead2 = await fx.createQualifiedLead('Bavaria Gears');
    const slot2 = defaultSendLaterSlot(fx.getNow(), 'Germany');
    const s2 = await fx.bda('post', `/projects/${fx.proj.id}/leads/${lead2.id}/email/schedule`, {
      to: lead2.contact_email,
      reviewed: await previewMessage(fx.bda, `/projects/${fx.proj.id}/leads/${lead2.id}/email`, {
          to: lead2.contact_email, subject: 'Question for {{company}}', html: '<p>Hello {{company}}, short question.</p>',
        }),
        subject: 'Question for {{company}}',
      html: '<p>Hello {{company}}, short question.</p>',
      scheduled_for: slot2.iso,
    });
    assert.equal(s2.status, 201, s2.text);
    const cancelled = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/outbox/${s2.body.id}/cancel`,
      { restore_draft: true },
    );
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.body.status, 'CANCELLED');

    fx.setNow(slot2.scheduled_for + 60_000);
    await fx.sendLater.tick(fx.getNow());
    assert.equal(fx.sent.length, 1); // Cancelled email never sends.
  } finally {
    fx.dispose();
  }
});

test('send later re-checks every gate at send time and turns blocked sends into drafts with bell notices', async () => {
  const cases: Array<{
    name: string;
    sabotage: (fx: Awaited<ReturnType<typeof createFixture>>, lead: { id: number; contact_email: string }) => void;
    reasonPattern: RegExp;
  }> = [
    {
      name: 'company reverted to NOT_A_FIT',
      sabotage: (fx, lead) => {
        fx.db
          .prepare(
            `INSERT INTO lead_status_events
              (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
             VALUES (?,?,'QUALIFIED','NOT_A_FIT',NULL,'Manager',?,'person','Not relevant')`,
          )
          .run(fx.proj.id, lead.id, new Date(fx.getNow()).toISOString());
      },
      reasonPattern: /not a fit/i,
    },
    {
      name: 'company brand changed to one without a mailbox',
      sabotage: (fx, lead) => {
        fx.db.prepare('UPDATE leads SET brand_id=? WHERE id=?').run(fx.brand2.id, lead.id);
      },
      reasonPattern: /brand/i,
    },
    {
      name: 'mailbox paused before send time',
      sabotage: (fx) => {
        fx.db
          .prepare("UPDATE mailboxes SET paused_at=?, pause_reason='Bounce limit' WHERE id=?")
          .run(new Date(fx.getNow()).toISOString(), fx.mailboxId);
      },
      reasonPattern: /mailbox|paused|ready/i,
    },
    {
      name: 'recipient opted out / suppressed before send time',
      sabotage: (fx, lead) => {
        fx.db
          .prepare("INSERT INTO email_suppressions (recipient,reason,created_at,source) VALUES (?,'Opted out',?,'link')")
          .run(lead.contact_email.toLowerCase(), new Date(fx.getNow()).toISOString());
      },
      reasonPattern: /opted out/i,
    },
    {
      name: 'daily mailbox limit reached before send time',
      sabotage: (fx) => {
        fx.db.prepare('UPDATE mailboxes SET daily_cap=1 WHERE id=?').run(fx.mailboxId);
        const other = fx.db
          .prepare(
            "INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,'Cap Fill','capfill',?,?)",
          )
          .run(fx.proj.id, new Date(fx.getNow()).toISOString(), new Date(fx.getNow()).toISOString()).lastInsertRowid;
        fx.db
          .prepare(
            "INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id) VALUES ('cap-fill-1',?,?,'other@x.example','SENT',?,?)",
          )
          .run(fx.proj.id, other, fx.getNow() + 86_400_000, fx.mailboxId);
      },
      reasonPattern: /limit|cap|ready/i,
    },
    {
      name: 'recipient email removed from company before send time',
      sabotage: (fx, lead) => {
        fx.db.prepare("UPDATE leads SET contact_email='' WHERE id=?").run(lead.id);
      },
      reasonPattern: /recipient|contact/i,
    },
    {
      name: 'company archived before send time',
      sabotage: (fx, lead) => {
        fx.db
          .prepare("UPDATE leads SET archived_at=?, archived_reason='Closed' WHERE id=?")
          .run(new Date(fx.getNow()).toISOString(), lead.id);
      },
      reasonPattern: /archived/i,
    },
  ];

  for (const tc of cases) {
    const fx = await createFixture();
    try {
      const lead = await fx.createQualifiedLead(`Gate Co ${tc.name}`);
      const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
      const sched = await fx.bda(
        'post',
        `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
        {
          to: lead.contact_email,
          reviewed: await previewMessage(fx.bda, `/projects/${fx.proj.id}/leads/${lead.id}/email`, {
          to: lead.contact_email, subject: 'Check gates for {{company}}', html: '<p>Hello {{company}}, brief question.</p>',
        }),
        subject: 'Check gates for {{company}}',
          html: '<p>Hello {{company}}, brief question.</p>',
          scheduled_for: slot.iso,
          clear_draft: true,
        },
      );
      assert.equal(sched.status, 201, `${tc.name}: ${sched.text}`);

      tc.sabotage(fx, lead);

      fx.setNow(slot.scheduled_for);
      await fx.sendLater.tick(slot.scheduled_for);

      // Nothing was sent!
      assert.equal(fx.sent.length, 0, `${tc.name}: must not send`);

      // Scheduled email marked BLOCKED with reason.
      const row = fx.db
        .prepare('SELECT status, blocked_reason FROM scheduled_emails WHERE id=?')
        .get(sched.body.id) as { status: string; blocked_reason: string };
      assert.equal(row.status, 'BLOCKED', tc.name);
      assert.match(row.blocked_reason, tc.reasonPattern, `${tc.name}: got "${row.blocked_reason}"`);

      // Converted back into a draft for the sender with the reason.
      const draftRow = fx.db
        .prepare('SELECT document_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
        .get(fx.proj.id, lead.id, fx.bdaId) as { document_json: string } | undefined;
      assert.ok(draftRow, `${tc.name}: expected draft to be created`);
      const doc = JSON.parse(draftRow.document_json) as { subject: string; blocked_reason?: string };
      assert.equal(doc.subject, 'Check gates for {{company}}');
      assert.match(doc.blocked_reason || '', tc.reasonPattern);

      // Sender received a bell notification.
      const notif = fx.db
        .prepare('SELECT title FROM notifications WHERE account_id=? AND project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
        .get(fx.bdaId, fx.proj.id, lead.id) as { title: string } | undefined;
      assert.ok(notif, `${tc.name}: expected bell notification`);
      assert.match(notif.title, /could not be sent|scheduled email/i);
    } finally {
      fx.dispose();
    }
  }
});

type Fixture = Awaited<ReturnType<typeof createFixture>>;

/** Approves as the composer does: it proves which contact details the preview showed. */
async function approve(fx: Fixture, email: string, revision: number, status: number) {
  const { to, contact_id, contacts, subject, preview_text, html } = (await fx.bda('get', email + '/draft')).body.saved.document;
  const preview = await fx
    .bda('post', email + '/preview', { to, contact_id, contacts, subject, preview_text, html: html || '' })
    .expect(200);
  return fx
    .bda('post', email + '/draft/approve', {
      revision,
      recipient_details: preview.body.recipient_details,
    })
    .expect(status);
}

async function pickedRecipient(fx: Fixture, company: string, to: string) {
  const lead = await fx.createQualifiedLead(company);
  const path = `/projects/${fx.proj.id}/leads/${lead.id}`;
  const added = await fx
    .bda('post', path + '/contacts', {
      name: 'Nadia Haddad',
      role: 'Director',
      email: to,
    })
    .expect(201);
  await fx.bda('post',path+'/send-gate',{action:'address',email:to,note:'Confirmed by phone.'}).expect(200);
  checkedCompany(fx.db,fx.proj.id,lead.id);
  const doc = {
    to,
    contact_id: added.body.contact.id as number,
    subject: 'Question for {{contact_name|the team}}',
    preview_text: 'For {{contact_first_name|you}}',
    html: '<p>Hello {{contact_first_name|there}}, are you the {{contact_role|right person}}?</p>',
  };
  return { lead, path, doc, email: path + '/email' };
}

test('review: changed contact merge values require fresh AI approval through transport', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const { email, doc, lead } = await pickedRecipient(fx, 'Review Works', 'buyer@review.example');
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  await approve(fx, email, 1, 200);
  const schedule = async (status: number) =>
    fx
      .bda('post', email + '/schedule', {
        ...doc,
        reviewed: await previewMessage(fx.bda, email, doc),
        scheduled_for: due,
        clear_draft: true,
      })
      .expect(status);
  fx.db.prepare("UPDATE lead_contacts SET role='Manager' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, doc.contact_id);
  await schedule(409);
  assert.equal((await fx.bda('get', email + '/draft')).body.ai_unapproved, true);
  await approve(fx, email, 1, 200);
  await schedule(201);
  fx.db.prepare("UPDATE lead_contacts SET name='Anna' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, doc.contact_id);
  await fx.sendLater.tick(due);
  assert.equal(fx.sent.length, 0);
  const draft = (await fx.bda('get', email + '/draft').expect(200)).body.saved;
  assert.equal(draft.ai_unapproved, true);
  await approve(fx, email, draft.revision, 200);
  await schedule(201);
  fx.hooks.before = async () => {
    fx.db.prepare("UPDATE lead_contacts SET role='Buyer' WHERE project_id=? AND lead_id=? AND id=?")
      .run(fx.proj.id, lead.id, doc.contact_id);
  };
  await fx.sendLater.tick(due);
  assert.equal(fx.sent.length, 0);
});

test('review: batch review retains the saved contact at a shared address', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, doc, lead } = await pickedRecipient(fx, 'Batch Works', 'buyer@batch.example');
  fx.db.prepare('UPDATE leads SET contact_email=? WHERE project_id=? AND id=?')
    .run(doc.to, fx.proj.id, lead.id);
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  const batch = await fx.bda('post', `/projects/${fx.proj.id}/email/draft-ai/batch`, {
    lead_ids: [lead.id],
  }).expect(200);
  const [item] = batch.body.drafts;
  assert.equal(item.contact_id, doc.contact_id);
});

test('review: single and bulk contact erasure scrub drafts and schedules after address changes', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  for (const bulk of [false, true]) {
    const { email, doc, lead, path } = await pickedRecipient(fx, 'Erase ' + bulk, bulk + '@erase.example');
    await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
    await fx.bda('post', email + '/schedule', { ...doc, reviewed: await previewMessage(fx.bda, email, doc), scheduled_for: due }).expect(201);
    fx.db.prepare('UPDATE lead_contacts SET email=? WHERE project_id=? AND lead_id=? AND id=?')
      .run(bulk ? '' : 'new@erase.example', fx.proj.id, lead.id, doc.contact_id);
    await fx.admin('delete', path + '/contacts' + (bulk ? '' : '/' + doc.contact_id)).expect(200);
    assert.deepEqual(fx.db.prepare(
      'SELECT status,to_email,contact_id,subject,html FROM scheduled_emails WHERE project_id=? AND lead_id=?',
    ).get(fx.proj.id, lead.id), { status: 'CANCELLED', to_email: '', contact_id: null, subject: '', html: '' });
    assert.equal((await fx.bda('get', email + '/draft')).body.saved.document, null);
  }
});

test('review: time-only edit keeps a legacy AI schedule without a contact id deliverable', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { snapshot } = await import('../server/draft-review');
  const { email, doc, lead } = await pickedRecipient(fx, 'Legacy Works', 'buyer@legacy.example');
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const msg = { to: doc.to, subject: 'A question', html: '<p>Could we speak?</p>' };
  const { body } = await fx.bda('post', email + '/schedule', { ...msg, scheduled_for: due }).expect(201);
  fx.db.prepare(`UPDATE scheduled_emails SET contact_id=NULL,ai_origin=1,ai_approved_at=created_at,
    ai_approved_by_id=account_id,approval_hash=? WHERE project_id=? AND lead_id=? AND id=?`)
    .run(snapshot(msg), fx.proj.id, lead.id, body.id);
  const url = `/projects/${fx.proj.id}/outbox/${body.id}`;
  await fx.bda('put', url, { scheduled_for: due + 3600000 }).expect(200);
  await fx.bda('put', url, { contact_id: doc.contact_id }).expect(409);
  await fx.sendLater.tick(due + 3600000);
  assert.equal(fx.sent.length, 1);
});

test('picked contact fills preview and immediate send, including a restored draft', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { composerMessage } = await import('../shared/email');
  const { email, doc, lead } = await pickedRecipient(fx, 'Picker Works', 'nadia@picker.example');
  const draft = await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  const restored = draft.body.document;
  assert.equal(restored.contact_id, doc.contact_id);
  const preview = await fx.bda('post', email + '/preview', restored).expect(200);
  assert.match(preview.body.html, /Hello Nadia, are you the Director/);
  assert.doesNotMatch(preview.body.html, /Alex/);
  const typed = await fx
    .bda('post', email + '/preview', {
      ...doc,
      contact_id: undefined,
      to: doc.to.toUpperCase(),
    })
    .expect(200);
  assert.match(typed.body.text, /Hello Nadia/);
  const message = composerMessage(restored, [], false);
  assert.equal(message.contact_id, doc.contact_id);
  await fx.bda('post', email, { ...message, reviewed: preview.body.reviewed }).expect(201);
  assert.equal(fx.sent[0].subject, 'Question for Nadia Haddad');
  assert.match(fx.sent[0].text, /Hello Nadia, are you the Director/);
  const unknown = { ...doc, contact_id: undefined, to: 'new@picker.example' };
  const fallback = await fx.bda('post', email + '/preview', unknown).expect(200);
  assert.match(fallback.body.text, /Hello there, are you the right person/);
  assert.doesNotMatch(fallback.body.html, /Alex|Nadia/);
  await fx.bda('post',email,{ ...unknown, reviewed: fallback.body.reviewed }).expect(409);
  await fx.bda('post',email.replace(/\/email$/, '/send-gate'),{action:'address',email:unknown.to,note:'Confirmed by phone.'}).expect(200);
  await fx.bda('post', email, { ...unknown, reviewed: fallback.body.reviewed }).expect(409);
  checkedCompany(fx.db,fx.proj.id,lead.id);
  await fx.bda('post', email, { ...unknown, reviewed: fallback.body.reviewed }).expect(201);
  assert.equal(fx.sent[1].subject, 'Question for the team');
  assert.match(fx.sent[1].text, /Hello there/);
  const missing = await fx
    .bda('post', email + '/preview', {
      ...unknown,
      html: '<p>Hello {{contact_name}}, are you {{contact_name}}?</p>',
    })
    .expect(200);
  // The greeting does without a name; the rest of the message cannot.
  assert.match(missing.body.text, /^Hello, are you /);
  assert.deepEqual(missing.body.missing_merge_fields, ['contact_name']);
  await fx.bda('post', email, { ...doc, to: lead.contact_email }).expect(400);
  assert.equal(fx.sent.length, 2);
});

test('a picked contact must match both the company and address on every route', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, doc, lead } = await pickedRecipient(fx, 'First Works', 'nadia@first.example');
  const other = await fx.createQualifiedLead('Second Works');
  const otherEmail = `/projects/${fx.proj.id}/leads/${other.id}/email`;
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  for (const url of [email, otherEmail]) {
    const invalid = url === email ? { ...doc, to: lead.contact_email } : doc;
    await fx.bda('post', url + '/preview', invalid).expect(400);
    await fx.bda('put', url + '/draft', { ...invalid, revision: 0 }).expect(400);
    await fx.bda('post', url, invalid).expect(400);
    await fx.bda('post', url + '/schedule', { ...invalid, scheduled_for: due }).expect(400);
  }
  assert.equal(fx.sent.length, 0);
});

test('Outbox keeps the picked person across edits and rechecks their address on delivery', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  for (const name of ['Sent', 'Stale']) {
    const { email, doc, lead } = await pickedRecipient(
      fx,
      name + ' Works',
      name.toLowerCase() + '@works.example',
    );
    // A second person with this address makes an address-only lookup insufficient.
    fx.db
      .prepare(`UPDATE leads SET contact_email=? WHERE project_id=? AND id=?`)
      .run(doc.to, fx.proj.id, lead.id);
    const scheduled = await fx
      .bda('post', email + '/schedule', { ...doc, reviewed: await previewMessage(fx.bda, email, doc), scheduled_for: due })
      .expect(201);
    const id = scheduled.body.id;
    await fx.bda('put', `/projects/${fx.proj.id}/outbox/${id}`, { to: doc.to }).expect(200);
    assert.equal(
      fx.db
        .prepare('SELECT contact_id FROM scheduled_emails WHERE project_id=? AND id=?')
        .pluck()
        .get(fx.proj.id, id),
      doc.contact_id,
    );
    if (name === 'Stale') {
      fx.db
        .prepare(
          "UPDATE lead_contacts SET email='changed@works.example' WHERE project_id=? AND lead_id=? AND id=?",
        )
        .run(fx.proj.id, lead.id, doc.contact_id);
    }
  }
  await fx.sendLater.tick(due);
  assert.equal(fx.sent.length, 1);
  assert.equal(fx.sent[0].to, 'sent@works.example');
  assert.equal(fx.sent[0].subject, 'Question for Nadia Haddad');
  assert.match(fx.sent[0].text, /Hello Nadia, are you the Director/);
  assert.equal(
    fx.db
      .prepare('SELECT status FROM scheduled_emails WHERE project_id=? AND to_email=?')
      .pluck()
      .get(fx.proj.id, 'stale@works.example'),
    'BLOCKED',
  );
});

async function queued(fx: Fixture, name: string) {
  const lead = await fx.createQualifiedLead(name);
  const base = `/projects/${fx.proj.id}`;
  const email = `${base}/leads/${lead.id}/email`;
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const doc = {
    subject: 'Short question',
    html: '<p>Would you like the details?</p>',
    to: lead.contact_email,
    preview_text: '',
  };
  const result = await fx.bda('post', email + '/schedule', { ...doc, scheduled_for: due });
  assert.equal(result.status, 201, result.text);
  return {
    lead,
    base,
    email,
    doc,
    due,
    id: result.body.id,
    url: base + '/outbox/' + result.body.id,
  };
}

test('Outbox only resolves DNA when used, once per scheduled item', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Merge Works');
  const prepared = t.mock.method(fx.db, 'prepare');
  const reads = async () => {
    prepared.mock.resetCalls();
    const res = await fx.bda('get', a.base + '/outbox').expect(200);
    assert.equal(res.body.items[0].blocked_reason, '');
    return prepared.mock.calls.filter(call => /FROM dna_runs\s+WHERE project_id = \?/i.test(String(call.arguments[0]))).length;
  };
  assert.equal(await reads(), 0);
  fx.db.prepare("UPDATE scheduled_emails SET subject='{{DNA_what|Short question}}' WHERE project_id=? AND id=?")
    .run(fx.proj.id, a.id);
  assert.equal(await reads(), 1);
});

test('restoring edited AI mail preserves it through an identity correction', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Edited Works');
  const { db, bdaId, proj: { id: p } } = fx;
  recordGeneration(db, p, a.lead.id, bdaId, 'first-email', { ...a.doc, subject: 'Original' },
    { removed_banned_phrases: [], flagged_numbers: [] });
  db.prepare('UPDATE scheduled_emails SET ai_origin=1 WHERE project_id=? AND id=?').run(p, a.id);
  await fx.bda('post', a.url + '/cancel', { restore_draft: true }).expect(200);
  const draft = () => db.prepare('SELECT machine_written,document_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
    .get(p, a.lead.id, bdaId) as { machine_written: number; document_json: string };
  assert.equal(draft().machine_written, 0);
  // An older restore had no explicit marker.
  db.prepare('UPDATE email_drafts SET machine_written=NULL WHERE project_id=? AND lead_id=?').run(p, a.lead.id);
  db.prepare("UPDATE leads SET country='France' WHERE project_id=? AND id=?").run(p, a.lead.id);
  assert.equal(JSON.parse(draft().document_json).subject, a.doc.subject);
});

test('a scheduled reply keeps its incoming message when restored from Outbox', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const lead = await fx.createQualifiedLead('Reply Works');
  const base = `/projects/${fx.proj.id}`;
  const email = `${base}/leads/${lead.id}/email`;
  const stamp = new Date(fx.getNow()).toISOString();
  const incoming = fx.db.prepare(
    `INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
       from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,mailbox_id,created_at)
     VALUES ('test','a',1,'<reply@example.org>','[]',?,'Alex','outreach@example.com','Details',
       'Please send details.',?,?,?,?,?)`,
  ).run(lead.contact_email, stamp, fx.proj.id, lead.id, fx.mailboxId, stamp);
  const id = Number(incoming.lastInsertRowid);
  const { composerMessage } = await import('../shared/email');
  const doc = {
    to: lead.contact_email,
    subject: 'Re: Details',
    preview_text: '',
    html: '<p>We can discuss the details.</p>',
    reply_to_message_id: id,
  };
  await fx.bda('put', email + '/draft', { ...doc, revision: 0 }).expect(200);
  await fx.bda('post', email + '/schedule', {
    ...doc, html: '<p>See https://example.org/details</p>',
    scheduled_for: defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for,
  }).expect(400);
  const queued = await fx.bda('post', email + '/schedule', {
    ...composerMessage(doc, [], true),
    scheduled_for: defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for,
  }).expect(201);
  await fx.bda('post', `${base}/outbox/${queued.body.id}/cancel`, { restore_draft: true }).expect(200);
  const offer = await fx.bda('get', email + '/draft').expect(200);
  assert.equal(offer.body.saved.document.reply_to_message_id, id);
  assert.equal(offer.body.mailbox.mailbox_id, fx.mailboxId);
  const batch = await fx.bda('post', base + '/email/draft-ai/batch', { lead_ids: [lead.id] }).expect(200);
  assert.equal(batch.body.drafts[0].reply_to_message_id, id);
  assert.equal(fx.sent.length, 0);
});

test('1 · rescheduling a due sibling wins during transport', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'First Works');
  const b = await queued(fx, 'Second Works');
  const c = await queued(fx, 'Third Works');
  fx.setNow(a.due);
  let edited, cancelled;
  fx.hooks.before = async () => {
    fx.hooks.before = undefined;
    edited = (
      await fx.bda('put', b.url, { subject: 'Later version', scheduled_for: b.due + 3600000 })
    ).status;
    cancelled = (await fx.bda('post', c.url + '/cancel')).status;
  };
  await fx.sendLater.tick();
  assert.deepEqual([edited, cancelled], [200, 200]);
  assert.equal(fx.sent.length, 1);
  await fx.sendLater.tick(b.due + 3600000);
  assert.deepEqual(
    fx.sent.map((m) => m.subject),
    ['Short question', 'Later version'],
  );
});

test('2 · stale lead and membership loss at transport both block', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Stale Works');
  await queued(fx, 'Removed Works');
  fx.db
    .prepare('UPDATE leads SET revision=revision+1 WHERE project_id=? AND id=?')
    .run(fx.proj.id, a.lead.id);
  fx.hooks.before = async () => {
    fx.db
      .prepare('DELETE FROM project_members WHERE project_id=? AND account_id=?')
      .run(fx.proj.id, fx.bdaId);
  };
  await fx.sendLater.tick(a.due);
  assert.equal(fx.sent.length, 0);
  assert.equal(
    fx.db.prepare("SELECT count(*) FROM scheduled_emails WHERE status='BLOCKED'").pluck().get(),
    2,
  );
});

test('4 · forged flags and changed AI snapshots cannot schedule', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { doc, email, due } = await queued(fx, 'Reviewed Works');
  const generated = await fx.bda('post', email + '/draft-ai', { angle: 'intro' });
  assert.equal(generated.status, 200, generated.text);
  const message = { ...doc, subject: generated.body.subject, html: generated.body.html };
  const payload = { ...message, reviewed: await previewMessage(fx.bda, email, message), scheduled_for: due, ai_approved: true, ai_origin: true };
  await fx.bda('post', email + '/schedule', payload).expect(409);
  await fx.bda('put', email + '/draft', { revision: 0, ...message }).expect(200);
  await approve(fx, email, 2, 409);
  await approve(fx, email, 1, 200);
  await fx
    .bda('post', email + '/schedule', { ...payload, to: 'different@example.org' })
    .expect(409);
  const scheduled = await fx
    .bda('post', email + '/schedule', { ...payload, ai_approved: false, ai_origin: false })
    .expect(201);
  assert.equal(scheduled.body.ai_origin, true);
  await fx
    .bda('put', `/projects/${fx.proj.id}/outbox/${scheduled.body.id}`, {
      subject: 'Changed subject',
    })
    .expect(409);
  await fx
    .bda('put', email + '/draft', { revision: 1, ...message, subject: 'New version' })
    .expect(200);
  await fx.bda('post', email + '/schedule', payload).expect(409);
});

test('6 · locked Outbox hides addresses and message content in every status', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { lead, base, url } = await queued(fx, 'Locked Works');
  fx.db
    .prepare(
      `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason)
 VALUES (?,?,'QUALIFIED','NOT_A_FIT','Manager',?,'person','No fit')`,
    )
    .run(fx.proj.id, lead.id, new Date(fx.getNow()).toISOString());
  const cancelled = await fx.bda('post', url + '/cancel').expect(200);
  const all = await fx.bda('get', base + '/outbox?status=ALL').expect(200);
  for (const row of [cancelled.body, all.body.items[0]]) {
    assert.equal(row.contact_locked, true);
    assert.equal(row.to_email + row.html + row.subject + row.preview_text, '');
  }
  await fx.admin('delete', base + '/leads/' + lead.id + '/contact').expect(200);
  assert.equal(
    fx.db
      .prepare('SELECT to_email FROM scheduled_emails WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(fx.proj.id, lead.id),
    '',
  );
});

test('8 · recovery reconciles confirmed and ambiguous deliveries without drafts', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Confirmed Works');
  const b = await queued(fx, 'Uncertain Works');
  fx.setNow(a.due);
  await fx.sendLater.tick();
  fx.db.prepare("UPDATE scheduled_emails SET status='SENDING',sent_message_id=NULL").run();
  fx.db
    .prepare("UPDATE email_deliveries SET status='UNKNOWN' WHERE delivery_key=?")
    .run('scheduled:' + b.id);
  await fx.sendLater.tick(a.due + 700000);
  assert.deepEqual(fx.db.prepare('SELECT status FROM scheduled_emails ORDER BY id').pluck().all(), [
    'SENT',
    'BLOCKED',
  ]);
  assert.equal(fx.db.prepare('SELECT count(*) FROM email_drafts').pluck().get(), 0);
  assert.equal(fx.sent.length, 2);
});

test('9 · blocking and cancelling preserve newer drafts', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Blocked Works');
  const b = await queued(fx, 'Cancelled Works');
  for (const item of [a, b])
    await fx
      .bda('put', item.email + '/draft', { ...item.doc, revision: 0, subject: 'Keep my changes' })
      .expect(200);
  await fx.bda('post', b.url + '/cancel', { restore_draft: true }).expect(200);
  fx.db.prepare("UPDATE mailboxes SET paused_at='paused' WHERE project_id=?").run(fx.proj.id);
  await fx.sendLater.tick(a.due);
  for (const item of [a, b]) {
    const res = await fx.bda('get', item.email + '/draft');
    assert.equal(res.body.saved.document.subject, 'Keep my changes');
  }
  await fx.bda('post', a.url + '/restore', { revision: 0 }).expect(409);
  await fx.bda('post', a.url + '/restore', { revision: 1 }).expect(200);
  assert.equal(
    (await fx.bda('get', a.email + '/draft')).body.saved.document.subject,
    a.doc.subject,
  );
});

test('12 · template revision survives draft restore and scheduled delivery', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { base, email, doc, due, url } = await queued(fx, 'Template Works');
  await fx.bda('post', url + '/cancel');
  const tpl = await fx
    .admin('post', base + '/templates', { name: 'First', subject: doc.subject, html: doc.html })
    .expect(201);
  await fx.admin('post', base + '/templates/' + tpl.body.id + '/approve').expect(200);
  const draft = { ...doc, template_id: tpl.body.id, template_revision: 1 };
  await fx.bda('put', email + '/draft', { ...draft, revision: 0 }).expect(200);
  const saved = (await fx.bda('get', email + '/draft')).body.saved.document;
  assert.equal(saved.template_id, tpl.body.id);
  await fx
    .bda('post', email + '/schedule', { ...saved, template_revision: 999, scheduled_for: due })
    .expect(404);
  await fx.bda('post', email + '/schedule', { ...saved, scheduled_for: due }).expect(201);
  await fx.sendLater.tick(due);
  assert.deepEqual(
    fx.db
      .prepare("SELECT template_id,template_revision FROM email_messages WHERE status='SENT'")
      .get(),
    { template_id: tpl.body.id, template_revision: 1 },
  );
});

test('project inbox failure holds scheduled sends before and during transport until recovery', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Inbox Works');
  fx.db
    .prepare(
      `INSERT INTO mailboxes(project_id,brand_id,imap_enabled,imap_last_error,created_at,created_by)
    VALUES (?,?,1,'failed','','test')`,
    )
    .run(fx.proj.id, fx.brand1.id);
  const sync = (error: string) =>
    fx.db
      .prepare('UPDATE mailboxes SET imap_last_error=? WHERE project_id=? AND imap_enabled=1')
      .run(error, fx.proj.id);
  await fx.sendLater.tick(a.due);
  assert.equal(fx.sent.length, 0);
  sync('');
  fx.hooks.before = async () => {
    sync('failed');
  };
  await fx.bda('post', a.email, a.doc).expect(409);
  assert.equal(fx.sent.length, 0);
  sync('');
  await fx.sendLater.tick(a.due);
  assert.equal(fx.sent.length, 0);
  assert.equal(fx.db.prepare('SELECT status FROM scheduled_emails').pluck().get(), 'SCHEDULED');
  fx.hooks.before = undefined;
  sync('');
  await fx.sendLater.tick(a.due);
  assert.equal(fx.sent.length, 1);
});

test('composer refuses a project or company archived during transport', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  for (const table of ['leads', 'projects']) {
    const a = await queued(fx, table + ' Works');
    fx.hooks.before = async () => {
      if (table === 'leads')
        fx.db
          .prepare("UPDATE leads SET archived_at='now' WHERE project_id=? AND id=?")
          .run(fx.proj.id, a.lead.id);
      else fx.db.prepare("UPDATE projects SET archived_at='now' WHERE id=?").run(fx.proj.id);
    };
    await fx.bda('post', a.email, a.doc).expect(409);
    assert.equal(fx.sent.length, 0);
  }
});

test('overdue Saturday mail waits for Monday opening and keeps its original time', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Weekend Works');
  await fx.sendLater.tick(Date.parse('2026-12-19T20:00:00Z'));
  const monday = Date.parse('2026-12-21T07:00:00Z');
  assert.equal(fx.sent.length, 0);
  assert.deepEqual(
    fx.db.prepare('SELECT scheduled_for,original_scheduled_for FROM scheduled_emails').get(),
    { scheduled_for: monday, original_scheduled_for: a.due },
  );
  await fx.sendLater.tick(monday);
  assert.equal(fx.sent.length, 1);
});

test('schedule and edit reject addresses absent from the company', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Address Works');
  const to = 'unknown@example.org';
  await fx.bda('post', a.email + '/schedule', { ...a.doc, to, scheduled_for: a.due }).expect(400);
  await fx.bda('put', a.url, { to }).expect(400);
  assert.equal(fx.db.prepare('SELECT to_email FROM scheduled_emails').pluck().get(), a.doc.to);
});

test('QA 2 - scheduling a draft twice reserves one Outbox item', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const lead = await fx.createQualifiedLead('Alpine Motors');
  const base = '/projects/' + fx.proj.id;
  const email = base + '/leads/' + lead.id + '/email';
  const doc = {
    to: lead.contact_email,
    subject: 'Hello',
    html: '<p>Quick question?</p>',
    preview_text: '',
  };
  await fx.bda('put', email + '/draft', { ...doc, revision: 0 }).expect(200);
  const schedule = () =>
    fx
      .bda('post', email + '/schedule', {
        ...doc,
        clear_draft: true,
        scheduled_for: defaultSendLaterSlot(fx.getNow(), 'Germany').iso,
      })
      .expect(201);
  const [first, retry] = await Promise.all([schedule(), schedule()]);
  assert.equal(retry.body.id, first.body.id);
  assert.equal((await fx.bda('get', base + '/outbox')).body.counts.SCHEDULED, 1);
  assert.equal((await fx.bda('get', email + '/draft')).body.saved.revision, 0);
});

test('QA 11 - Outbox counts respect company, sender and all statuses', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { base, lead } = await queued(fx, 'First Company');
  const other = await fx.createQualifiedLead('Other Company');
  for (const caller of [fx.admin, fx.bda]) {
    const counts = async (id: number) =>
      (await caller('get', base + '/outbox?status=CANCELLED&lead_id=' + id)).body.counts;
    assert.equal((await counts(other.id)).SCHEDULED, 0);
    assert.equal((await counts(lead.id)).SCHEDULED, 1);
  }
});

test('QA 2 - a request ID consumes only its saved draft revision and survives cancellation', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const lead = await fx.createQualifiedLead('Saved Company');
  const base = '/projects/' + fx.proj.id;
  const email = base + '/leads/' + lead.id + '/email';
  const doc = {
    to: lead.contact_email,
    subject: 'Hello',
    html: '<p>Quick question?</p>',
    preview_text: '',
  };
  const save = (revision: number) =>
    fx.bda('put', email + '/draft', { ...doc, revision }).expect(200);
  await save(0);
  const saved = await save(1);
  const request = {
    ...doc,
    clear_draft: true,
    request_id: randomUUID(),
    draft_revision: saved.body.revision,
    scheduled_for: defaultSendLaterSlot(fx.getNow(), 'Germany').iso,
  };
  const submit = (changes = {}) => fx.bda('post', email + '/schedule', { ...request, ...changes });
  await submit({ draft_revision: 1 }).expect(409);
  const { body } = await submit().expect(201);
  await submit({ request_id: randomUUID() }).expect(409);
  await submit({ subject: 'Different subject' }).expect(409);
  await fx.bda('post', base + '/outbox/' + body.id + '/cancel', {}).expect(200);
  await save(0);
  const replay = (await submit().expect(201)).body;
  assert.equal(replay.id, body.id);
  assert.equal(replay.status, 'CANCELLED');
  assert.equal((await fx.bda('get', email + '/draft')).body.saved.revision, 1);
  assert.equal((await fx.bda('get', base + '/outbox')).body.counts.SCHEDULED, 0);
});

test('delta: archived interrupted sends release recipient and deletion locks without resending', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const a = await queued(fx, 'Interrupted Works');
  const { db, proj } = fx;
  const stamp = new Date(fx.getNow()).toISOString();
  db.prepare('UPDATE projects SET archived_at=? WHERE id=?').run(stamp, proj.id);
  db.prepare(
    "UPDATE scheduled_emails SET status='SENDING',updated_at=? WHERE project_id=? AND id=?",
  ).run(stamp, proj.id, a.id);
  const funnel = db
    .prepare(
      `INSERT INTO funnels(project_id,name,steps_json,created_at,created_by)
    VALUES(?,'Test','[]',?,'QA')`,
    )
    .run(proj.id, stamp).lastInsertRowid;
  db.prepare(
    `INSERT INTO funnel_enrollments(project_id,funnel_id,lead_id,recipient,lead_revision,training_version,
    account_id,created_by,status,next_send_at,created_at,updated_at)
    VALUES(?,?,?,'sequence@example.org',1,1,?,'QA','SENDING',0,?,?)`,
  ).run(proj.id, funnel, a.lead.id, fx.bdaId, stamp, stamp);
  const reserve =
    db.prepare(`INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at)
    VALUES(?, ?, ?, ?, 'SENDING', ?)`);
  reserve.run('scheduled:' + a.id, proj.id, a.lead.id, a.doc.to, fx.getNow());
  fx.setNow(fx.getNow() + 700000);
  reserve.run('active', proj.id, a.lead.id, 'active@example.org', fx.getNow());
  await fx.funnels.tick();
  await fx.sendLater.tick();
  assert.deepEqual(db.prepare('SELECT status FROM email_deliveries ORDER BY id').pluck().all(), [
    'UNKNOWN',
    'SENDING',
  ]);
  for (const table of ['scheduled_emails', 'funnel_enrollments']) {
    assert.equal(
      db
        .prepare('SELECT status FROM ' + table + ' WHERE project_id=?')
        .pluck()
        .get(proj.id),
      'BLOCKED',
    );
  }
  assert.equal(db.prepare('SELECT count(*) FROM email_drafts').pluck().get(), 0);
  assert.equal(fx.sent.length, 0);
  await fx.admin('delete', a.base, { confirm_name: proj.name }).expect(409);
  fx.setNow(fx.getNow() + 700000);
  await fx.admin('delete', a.base, { confirm_name: proj.name }).expect(200);
  assert.equal(
    db.prepare("SELECT status FROM email_deliveries WHERE delivery_key='active'").pluck().get(),
    'UNKNOWN',
  );
});

test('contact batches are atomic, personal, staggered and recheck each address', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.dispose());
  const lead = await fx.createQualifiedLead('Pump Makers');
  const base = '/projects/' + fx.proj.id + '/leads/' + lead.id + '/email/schedule';
  const contacts = ['Amal', 'Bea', 'Carl'].map((name) => {
    const email = name.toLowerCase() + '@pumps.example';
    const id = Number(
      fx.db
        .prepare(
          "INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by) VALUES (?,?,?,?,'Manager','management',?,'','https://pumps.example','Team',?,'QA')",
        )
        .run(fx.proj.id, lead.id, name, name.toLowerCase(), email, new Date().toISOString())
        .lastInsertRowid,
    );
    return { id, email };
  });
  for(const {email} of contacts)
    await fx.bda('post',base.replace('/email/schedule','/send-gate'),{action:'address',email,note:'Confirmed by phone.'}).expect(200);
  checkedCompany(fx.db,fx.proj.id,lead.id);
  const data = {
    to: contacts[0].email,
    contacts,
    subject: 'For {{contact_name}}',
    html: '<p>Hello {{contact_first_name}}, interested in a call?</p>',
    scheduled_for: 'next',
  };
  assert.equal((await fx.sales('post', base, data)).status, 403);
  const tooMany = await fx.bda('post', base, { ...data, contacts: [...contacts, contacts[0]] }).expect(400);
  assert.match(tooMany.body.error, /3 people per company/);
  await fx.bda('post', base, { ...data, contact_id: contacts[0].id }).expect(400);
  await fx.bda('post', base, { ...data, contacts: [contacts[0], contacts[0]] }).expect(400);
  assert.equal(
    (
      await fx.bda('post', base, {
        ...data,
        contacts: [contacts[0], { ...contacts[1], id: contacts[2].id }],
      })
    ).status,
    409,
  );
  // A single review covers only the exact saved set. It cannot be reused for a different group.
  const email = base.slice(0, -'/schedule'.length);
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  const draft = { to: data.to, contacts, subject: data.subject, html: data.html, preview_text: '' };
  const saved = await fx.bda('put', email + '/draft', { revision: 0, ...draft }).expect(200);
  assert.equal(saved.body.ai_unapproved, true);
  await approve(fx, email, saved.body.revision, 200);
  await fx.bda('post', base, { ...data, contacts: contacts.slice(0, 2) }).expect(409);
  const batch = {
    ...data,
    reviewed: await previewMessage(fx.bda, email, data),
    clear_draft: true,
    draft_revision: saved.body.revision,
    request_id: randomUUID(),
  };
  const response = await fx.bda('post', base, batch);
  assert.equal(response.status, 201, response.text);
  assert.equal(response.body.ai_origin, true);
  const repeated = await fx.bda('post', base, batch).expect(201);
  assert.equal(repeated.body.id, response.body.id);
  const rows = fx.db
    .prepare(
      'SELECT scheduled_for FROM scheduled_emails WHERE project_id=? AND lead_id=? ORDER BY id',
    )
    .all(fx.proj.id, lead.id) as { scheduled_for: number }[];
  assert.equal(rows.length, 3);
  assert.equal(rows[1].scheduled_for - rows[0].scheduled_for, 7200000);
  fx.db
    .prepare("INSERT INTO email_suppressions(recipient,reason,created_at) VALUES (?,'Opt out',?)")
    .run(contacts[1].email, new Date().toISOString());
  for (const row of rows) {
    fx.setNow(row.scheduled_for);
    await fx.sendLater.tick();
  }
  assert.deepEqual(
    fx.sent.map((m) => [m.to, m.subject]),
    [
      [contacts[0].email, 'For Amal'],
      [contacts[2].email, 'For Carl'],
    ],
  );
  assert.match(fx.sent[1].text, /Hello Carl/);
  assert.notEqual(fx.sent[0].unsubscribeUrl, fx.sent[1].unsubscribeUrl);
  const audits = fx.db
    .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='email.scheduled'")
    .pluck()
    .all(fx.proj.id);
  assert.equal(audits.length, 3);
  assert.doesNotMatch(audits.join(' '), /Amal|Bea|Carl|@pumps/i);
  await fx.admin('put', email + '/draft', { revision: 0, ...draft }).expect(200);
  fx.db.prepare("UPDATE lead_contacts SET email='' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, contacts[1].id);
  await fx
    .admin('delete', email.slice(0, -'/email'.length) + '/contacts/' + contacts[1].id)
    .expect(200);
  assert.equal((await fx.admin('get', email + '/draft')).body.saved.document, null);
});

test('group approval covers later recipients and batch review leaves the group intact', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, path, doc, lead } = await pickedRecipient(fx, 'Group Works', 'nadia@group.example');
  const second = (await fx.bda('post', path + '/contacts', {
    name: 'Ben Buyer', role: 'Manager', email: 'ben@group.example',
  }).expect(201)).body.contact;
  await fx.bda('post',path+'/send-gate',{action:'address',email:second.email,note:'Confirmed by phone.'}).expect(200);
  checkedCompany(fx.db,fx.proj.id,lead.id);
  const contacts = [{ id: doc.contact_id, email: doc.to }, { id: second.id, email: second.email }];
  const draft = { ...doc, contact_id: undefined, contacts };
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  await fx.bda('put', email + '/draft', { revision: 0, ...draft }).expect(200);
  const review = await fx.bda('post', '/projects/' + fx.proj.id + '/email/draft-ai/batch', {
    lead_ids: [lead.id],
  }).expect(200);
  assert.equal(review.body.drafts[0].status, 'skipped');
  assert.deepEqual((await fx.bda('get', email + '/draft')).body.saved.document.contacts, contacts);
  const schedule = async (status: number) =>
    fx
      .bda('post', email + '/schedule', {
        ...draft,
        reviewed: await previewMessage(fx.bda, email, draft),
        scheduled_for: 'next',
        clear_draft: true,
      })
      .expect(status);
  await approve(fx, email, 1, 200);
  fx.db.prepare("UPDATE lead_contacts SET role='Owner' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, second.id);
  await schedule(409);
  assert.equal((await fx.bda('get', email + '/draft')).body.ai_unapproved, true);
  await approve(fx, email, 1, 200);
  const first = (await schedule(201)).body.scheduled_for;
  await fx.sendLater.tick(first);
  assert.equal(fx.sent[0].to, doc.to);
  fx.db.prepare("UPDATE lead_contacts SET name='Another person' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, second.id);
  await fx.sendLater.tick(first + 7200000);
  assert.equal(fx.sent.length, 1);
  const restored = (await fx.bda('get', email + '/draft')).body.saved;
  assert.equal(restored.ai_unapproved, true);
  assert.equal(restored.document.contact_id, second.id);
});

test('individual sends to different saved people respect the same company gap', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, doc, lead } = await pickedRecipient(fx, 'Gap Works', 'nadia@gap.example');
  const primary = { ...doc, contact_id: undefined, to: lead.contact_email };
  await fx.bda('post', email, { ...doc, reviewed: (await previewMessage(fx.bda, email, doc))[0] }).expect(201);
  const reviewed = (await previewMessage(fx.bda, email, primary))[0];
  const early = await fx.bda('post', email, { ...primary, reviewed }).expect(409);
  assert.match(early.body.error, /two working hours/);
  fx.setNow(fx.getNow() + 7200000);
  await fx.bda('post', email, { ...primary, reviewed }).expect(201);
  assert.deepEqual(fx.sent.map((mail) => mail.to), [doc.to, lead.contact_email]);
});

test('scheduled contacts keep their approved short signature and reject a changed signature', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const project = '/projects/' + fx.proj.id;
  const mailbox = project + '/mailboxes/' + fx.mailboxId;
  const design = { ...blankSignature, name: 'Alex', website: 'https://pumps.example' };
  const revision = (await fx.admin('get', project + '/mailboxes')).body.items[0].revision;
  const saved = await fx.admin('put', mailbox, { revision, signature_design: design }).expect(200);
  const { email, path, doc, lead } = await pickedRecipient(fx, 'Group Pumps', 'nadia@pumps.example');
  const contacts = [{ id: doc.contact_id, email: doc.to }];
  for (const name of ['Ben', 'Carl']) {
    const address = name.toLowerCase() + '@pumps.example';
    const person = await fx.bda('post', path + '/contacts', {
      name, role: 'Director', email: address,
    }).expect(201);
    await fx.bda('post', path + '/send-gate', {
      action: 'address', email: address, note: 'Confirmed by phone.',
    }).expect(200);
    contacts.push({ id: person.body.contact.id, email: address });
  }
  checkedCompany(fx.db,fx.proj.id,lead.id);
  const group = { ...doc, contact_id: undefined, contacts };
  const reviewed = await previewMessage(fx.bda, email, group);
  await fx.bda('post', email + '/schedule', {
    ...group, reviewed: reviewed.slice(0, 1), scheduled_for: 'next',
  }).expect(409);
  const queued = await fx.bda('post', email + '/schedule', {
    ...group, reviewed, scheduled_for: 'next',
  }).expect(201);
  const first = queued.body.scheduled_for;
  fx.setNow(first);
  await fx.sendLater.tick();
  const outbox = project + '/outbox';
  const pending = (await fx.bda('get', outbox).expect(200)).body.items;
  assert.equal(pending.length, 2);
  assert.ok(!pending[0].blocked_reason, pending[0].blocked_reason);
  const edit = await fx.bda('put', outbox + '/' + pending[0].id, { preview_only: true }).expect(200);
  assert.match(edit.body.text, /Alex/);
  assert.doesNotMatch(edit.body.text, /https:\/\/pumps\.example/);
  fx.setNow(first + 7200000);
  await fx.sendLater.tick();
  assert.deepEqual(fx.sent.map((message) => message.to), [doc.to, contacts[1].email]);
  for (const message of fx.sent) {
    assert.match(message.text, /Alex/);
    assert.doesNotMatch(message.text + message.html, /https:\/\/pumps\.example/);
  }
  await fx.admin('put', mailbox, {
    revision: saved.body.revision, signature_design: { ...design, name: 'Morgan' },
  }).expect(200);
  fx.setNow(first + 14400000);
  await fx.sendLater.tick();
  assert.equal(fx.sent.length, 2);
  const blocked = await fx.bda('get', outbox + '?status=BLOCKED').expect(200);
  assert.match(blocked.body.items[0].blocked_reason, /approve/);
});

test('signature designer restricts editing and embeds validated logos only in follow-ups', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.dispose());
  const p = '/projects/' + fx.proj.id;
  const path = p + '/mailboxes/' + fx.mailboxId;
  const revision = (await fx.admin('get', p + '/mailboxes')).body.items[0].revision;
  const design = {
    name: 'A <script>alert(1)</script>',
    title: 'Director',
    company: 'Pumps & Co',
    phone: '+49 123',
    website: 'https://pumps.example',
    links: [{ label: 'Book <now>', url: 'https://pumps.example/meet' }],
    layout: 'side' as const,
    logo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9tE6ukQAAAABJRU5ErkJggg==',
  };
  const input = { revision, signature_design: design, from_name: 'Pump Team' };
  await fx
    .admin('put', path, { ...input, from_name: 'Team\r\nBcc: extra@example.org' })
    .expect(400);
  for (const member of [fx.bda, fx.sales])
    assert.equal((await member('put', path, input)).status, 403);
  await fx.admin('post', '/admin/view-as', { account_id: fx.bdaId }).expect(200);
  await fx.admin('put', path, input).expect(403);
  await fx.admin('delete', '/admin/view-as');
  const other = (await fx.admin('post', '/projects', { name: 'Other project' })).body;
  for (const member of [fx.bda, fx.sales])
    await member('get', '/projects/' + other.id + '/signatures').expect(404);
  await fx
    .admin('put', path, {
      ...input,
      signature_design: {
        ...design,
        logo: 'data:image/png;base64,' + Buffer.alloc(204801).toString('base64'),
      },
    })
    .expect(413);
  for (const patch of [
    { website: 'javascript:alert(1)' },
    { logo: 'data:image/png;base64,YWJj' },
    { logo: 'data:image/png;base64,' + 'A'.repeat(280000) },
    { links: Array(4).fill(design.links[0]) },
  ]) {
    const res = await fx.admin('put', path, {
      ...input,
      signature_design: { ...design, ...patch },
    });
    assert.equal(res.status, 400);
  }
  const saved = await fx.admin('put', path, input);
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body.from_name, 'Pump Team');
  assert.match(saved.body.signature, /Director\nPumps & Co\n\+49 123/);
  await fx.admin('put', path, { ...input, signature_design: null }).expect(409);
  for (const member of [fx.bda, fx.sales]) {
    const preview = await member('get', p + '/signatures');
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body[0].design, design);
    assert.deepEqual(Object.keys(preview.body[0]).sort(), ['design', 'from_name', 'signature']);
  }
  const lead = await fx.createQualifiedLead('Test Company');
  const mail = p + '/leads/' + lead.id + '/email';
  const msg = {
    to: lead.contact_email,
    subject: 'Quick question',
    html: '<p>May we arrange a short call?</p>',
  };
  const hostile = await fx.bda('post', mail + '/preview', msg).expect(200);
  assert.match(hostile.body.html, /A &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(hostile.body.html, /<script>/);
  // Exercise the full delivery renderer directly. The gate refuses this signature.
  const rendered = renderHtmlEmail(msg.html, {
    projectId: fx.proj.id,
    context: mergeContext(fx.db, lead, input.from_name),
    fromName: input.from_name,
    fromEmail: 'outreach@example.com',
    signature: saved.body.signature,
    signatureDesign: design,
    previewText: '',
    includeFooter: false,
    images: 'cid',
    loadImages: () => new Map(),
  });
  const outgoing = embedSignatureLogo(rendered.html, design);
  assert.match(outgoing.html, /A &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(outgoing.html, /Book &lt;now&gt;/);
  assert.match(outgoing.html, /cid:signature-logo@innovista/);
  assert.doesNotMatch(outgoing.html, /<script>|data:image/);
  const refused = await fx.bda('post', mail, msg).expect(409);
  assert.match(refused.body.error, /bracket|Fill in/);
  const clean = await fx.admin('put', path, {
    ...input,
    revision: saved.body.revision,
    signature_design: { ...design, name: 'Alex', links: [{ ...design.links[0], label: 'Book now' }] },
  }).expect(200);
  const first = await fx.bda('post', mail, msg);
  assert.equal(first.status, 201, first.text);
  assert.match(fx.sent[0].text, /Director\nPumps & Co/);
  assert.ok(fx.sent[0].plainTextOnly);
  assert.doesNotMatch(fx.sent[0].text, /pumps\.example/);
  assert.equal(fx.sent[0].attachments?.length ?? 0, 0);
  fx.setNow(fx.getNow() + 4 * 86_400_000);
  await fx.bda('post', mail, msg).expect(409);
  const followup = { ...msg, subject: 'More about the pumps' };
  const preview = await fx.bda('post', mail + '/preview', followup);
  assert.match(preview.body.html, /data:image\/png/);
  assert.doesNotMatch(preview.body.html, /<script>/);
  const second = await fx.bda('post', mail, { ...followup, reviewed: preview.body.reviewed });
  assert.equal(second.status, 201, second.text);
  const m = fx.sent[1];
  assert.match(m.text, /https:\/\/pumps.example\/meet/);
  assert.match(m.html, /cid:signature-logo@innovista/);
  assert.match(m.html, /alt="Pumps &amp; Co logo"/);
  assert.doesNotMatch(m.html, /<script>|data:image/);
  assert.equal(m.attachments?.[0].cid, 'signature-logo@innovista');
  const plain = await fx
    .admin('put', path, { revision: clean.body.revision, signature: 'Regards <Team>' })
    .expect(200);
  assert.equal(plain.body.signature_design, null);
  const legacy = await fx.bda('post', mail + '/preview', msg).expect(200);
  assert.match(legacy.body.html, /Regards &lt;Team&gt;/);
  assert.match(legacy.body.text, /Regards <Team>/);
  assert.doesNotMatch(legacy.body.html, /data:image/);
});

test('review: erasing one person keeps mail addressed to a colleague at the same mailbox', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const { email, doc, lead, path } = await pickedRecipient(fx, 'Shared Works', 'sales@shared.example');
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  await fx.bda('post', email + '/schedule', { ...doc, reviewed: await previewMessage(fx.bda, email, doc), scheduled_for: due }).expect(201);
  const other = Number(
    fx.db
      .prepare(
        `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by)
         VALUES(?,?,'Alex Roy','alex roy','Buyer','purchasing',?,'','','',?,'QA')`,
      )
      .run(fx.proj.id, lead.id, doc.to, new Date().toISOString()).lastInsertRowid,
  );
  await fx.admin('delete', path + '/contacts/' + other).expect(200);
  assert.deepEqual(
    fx.db
      .prepare('SELECT status,to_email,contact_id FROM scheduled_emails WHERE project_id=? AND lead_id=?')
      .get(fx.proj.id, lead.id),
    { status: 'SCHEDULED', to_email: doc.to, contact_id: doc.contact_id },
  );
  assert.equal((await fx.bda('get', email + '/draft')).body.saved.document.contact_id, doc.contact_id);
});

test('review: approval is refused when the contact changed after the preview the sender read', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, doc, lead } = await pickedRecipient(fx, 'Seen Works', 'buyer@seen.example');
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  const preview = async () =>
    (await fx.bda('post', email + '/preview', doc).expect(200)).body.recipient_details as string;
  const seen = await preview();
  const shown = (await fx.bda('post', email + '/preview', doc).expect(200)).body;
  assert.equal(shown.subject, 'Question for Nadia Haddad');
  assert.equal(shown.preview_line, 'For Nadia');
  assert.match(seen, /^[a-f0-9]{64}$/);
  fx.db.prepare("UPDATE lead_contacts SET name='Anna Haddad' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, doc.contact_id);
  const refused = await fx
    .bda('post', email + '/draft/approve', { revision: 1, recipient_details: seen })
    .expect(409);
  assert.match(refused.body.error, /contact.*changed/i);
  assert.equal((await fx.bda('get', email + '/draft')).body.ai_unapproved, true);
  await fx
    .bda('post', email + '/draft/approve', { revision: 1, recipient_details: await preview() })
    .expect(200);
});

test('review: approval without proof of the preview is refused', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, doc } = await pickedRecipient(fx, 'Old Tab Works', 'buyer@oldtab.example');
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  const refused = await fx.bda('post', email + '/draft/approve', { revision: 1 }).expect(409);
  assert.match(refused.body.error, /preview/i);
});

test('review: erasing a contact also removes mail that names a contact record that no longer exists', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const { email, doc, lead, path } = await pickedRecipient(fx, 'Merged Works', 'nadia@merged.example');
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  await fx.bda('post', email + '/schedule', { ...doc, reviewed: await previewMessage(fx.bda, email, doc), scheduled_for: due }).expect(201);
  // As an earlier company merge left it: the person survives under another record.
  const survivor = doc.contact_id + 1000;
  fx.db.prepare('UPDATE lead_contacts SET id=? WHERE project_id=? AND lead_id=? AND id=?')
    .run(survivor, fx.proj.id, lead.id, doc.contact_id);
  await fx.admin('delete', path + '/contacts/' + survivor).expect(200);
  assert.deepEqual(
    fx.db.prepare('SELECT status,to_email FROM scheduled_emails WHERE project_id=? AND lead_id=?')
      .get(fx.proj.id, lead.id),
    { status: 'CANCELLED', to_email: '' },
  );
  assert.equal((await fx.bda('get', email + '/draft')).body.saved.document, null);
});

test('group approval needs the preview of every person, including later names and roles', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, path, doc, lead } = await pickedRecipient(fx, 'Preview Works', 'nadia@preview.example');
  const contacts = [{ id: doc.contact_id, email: doc.to }];
  for (const name of ['Ben', 'Clara']) {
    const added = await fx.bda('post', path + '/contacts', {
      name, role: 'Manager', email: name.toLowerCase() + '@preview.example',
    }).expect(201);
    const { id, email } = added.body.contact;
    contacts.push({ id, email });
  }
  const group = { ...doc, contact_id: undefined, contacts };
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  await fx.bda('put', email + '/draft', { ...group, revision: 0 }).expect(200);
  const preview = async () => (await fx.bda('post', email + '/preview', group).expect(200)).body;
  const check = (recipient_details?: string) =>
    fx.bda('post', email + '/draft/approve', { revision: 1, recipient_details });
  await check().expect(409);
  await check((await fx.bda('post', email + '/preview', doc)).body.recipient_details).expect(409);
  const original = await preview();
  assert.match(original.recipient_details, /^[a-f0-9]{64}$/);
  assert.equal(original.subject, 'Question for Nadia Haddad');
  assert.equal(original.other_previews[0].preview_line, 'For Ben');
  assert.equal(original.other_previews[1].subject, 'Question for Clara');
  assert.match(original.other_previews[1].html, /Hello Clara/);
  fx.db.prepare("UPDATE lead_contacts SET name='Ben Jones' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, contacts[1].id);
  await check(original.recipient_details).expect(409);
  const renamed = await preview();
  fx.db.prepare("UPDATE lead_contacts SET role='Owner' WHERE project_id=? AND lead_id=? AND id=?")
    .run(fx.proj.id, lead.id, contacts[2].id);
  await check(renamed.recipient_details).expect(409);
  await check((await preview()).recipient_details).expect(200);
});

test('group erasure respects shared first and later mailboxes and falls back for missing ids', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { email, path, doc, lead } = await pickedRecipient(fx, 'Shared Group', 'first@shared.example');
  const add = (name: string, address: string) => Number(fx.db.prepare(
    `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by)
     VALUES(?,?,?,?,'Buyer','purchasing',?,'','','',?,'QA')`,
  ).run(fx.proj.id, lead.id, name, name, address, new Date().toISOString()).lastInsertRowid);
  const second = 'second@shared.example';
  const contacts = [{ id: doc.contact_id, email: doc.to }, { id: add('Ben', second), email: second }];
  await fx.bda('put', email + '/draft', { ...doc, contact_id: undefined, contacts, revision: 0 }).expect(200);
  for (const address of [doc.to, second]) {
    await fx.admin('delete', path + '/contacts/' + add('Other', address)).expect(200);
    assert.deepEqual((await fx.bda('get', email + '/draft')).body.saved.document.contacts, contacts);
  }
  const survivor = add('Merged', second);
  fx.db.prepare('DELETE FROM lead_contacts WHERE project_id=? AND lead_id=? AND id=?')
    .run(fx.proj.id, lead.id, contacts[1].id);
  await fx.admin('delete', path + '/contacts/' + survivor).expect(200);
  assert.equal((await fx.bda('get', email + '/draft')).body.saved.document, null);
});

test('release: an outreach hold stops an email to several people and one confirmed in Ask IMT', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const { email, doc, lead } = await pickedRecipient(fx, 'Held Works', 'nadia@held.example');
  const hold = fx.db.prepare('UPDATE leads SET outreach_hold=? WHERE project_id=? AND id=?');
  const rows = () =>
    fx.db.prepare('SELECT count(*) FROM scheduled_emails WHERE project_id=? AND lead_id=?').pluck().get(fx.proj.id, lead.id);
  const several = { ...doc, contact_id: undefined, contacts: [{ id: doc.contact_id, email: doc.to }], scheduled_for: due };
  const project = fx.db.prepare('SELECT * FROM projects WHERE id=?').get(fx.proj.id) as never;
  const held = () => fx.db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(fx.proj.id, lead.id) as never;
  const user = fx.db.prepare("SELECT id,username,name,role FROM accounts WHERE role='admin' LIMIT 1").get() as never;
  hold.run('NEEDS_REVIEW', fx.proj.id, lead.id);
  await fx.bda('post', email + '/schedule', { ...several, reviewed: await previewMessage(fx.bda, email, several) }).expect(409);
  assert.throws(
    () => fx.sendLater.previewEmail(project, held(), user, { subject: 'Hello', body: 'Could we speak?' }),
    { status: 409 },
  );
  assert.throws(
    () => fx.sendLater.scheduleEmail(project, held(), user, { to: 'x@held.example', subject: 'Hello', body: 'Hi', scheduled_for: due }, 'sender'),
    { status: 409 },
  );
  assert.equal(rows(), 0);
  hold.run(null, fx.proj.id, lead.id);
  await fx.bda('post', email + '/schedule', { ...several, reviewed: await previewMessage(fx.bda, email, several) }).expect(201);
  assert.equal(rows(), 1);
});

test('review: approved AI mail stops when the qualification reasons it quotes change', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const due = defaultSendLaterSlot(fx.getNow(), 'Germany').scheduled_for;
  const { email, doc: base, lead } = await pickedRecipient(fx, 'Reason Works', 'buyer@reason.example');
  const doc = { ...base, html: '<p>Hello, we noticed this: {{why_qualified}}</p>' };
  fx.db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(fx.proj.id);
  fx.db.prepare("INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) SELECT id,1,revision,'{}',created_at,'Test' FROM projects WHERE id=?").run(fx.proj.id);
  const run = fx.db.prepare("INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) SELECT project_id,id,1,revision,'{}','[]','test','test',?,'Test' FROM leads WHERE id=?")
    .run(new Date(fx.getNow()).toISOString(), lead.id).lastInsertRowid;
  fx.db.prepare("UPDATE leads SET status='QUALIFIED',score=90,latest_run_id=?,training_version=1,qualified_revision=revision WHERE id=?").run(run, lead.id);
  const reasons = (text: string) =>
    fx.db.prepare('UPDATE qualification_runs SET result_json=? WHERE id=?').run(JSON.stringify({
      decision: 'QUALIFIED', score: 90, confidence: 90, summary: text, gaps: [], next_steps: [], exclusions: [],
      criteria: [{ criterion: 'Makes parts', outcome: 'MET', evidence: text, source_ids: ['S1'] }],
      outreach: { why_qualified: text },
    }), run);
  reasons('You press carbide parts.');
  await fx.bda('post', email + '/draft-ai', { angle: 'intro' }).expect(200);
  await fx.bda('put', email + '/draft', { revision: 0, ...doc }).expect(200);
  await approve(fx, email, 1, 200);
  await fx.bda('post', email + '/schedule', { ...doc, reviewed: await previewMessage(fx.bda, email, doc), scheduled_for: due, clear_draft: true }).expect(201);
  reasons('You closed your main plant.');
  await fx.sendLater.tick(due);
  assert.equal(fx.sent.length, 0);
  assert.equal((await fx.bda('get', email + '/draft').expect(200)).body.saved.ai_unapproved, true);
});

test('a scheduled email to a domain that accepts no mail returns to drafts and can be sent once repaired', async () => {
  const fx = await createFixture();
  try {
    const lead = await fx.createQualifiedLead('Closed Domain Works');
    const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
    const url = `/projects/${fx.proj.id}/leads/${lead.id}/email`;
    const message = { to: lead.contact_email, subject: 'Hello', html: '<p>A short note.</p>' };
    const { body } = await fx
      .bda('post', url + '/schedule', { ...message, scheduled_for: slot.iso })
      .expect(201);
    fx.hooks.domain = 'none';
    fx.setNow(slot.scheduled_for);
    await fx.sendLater.tick(slot.scheduled_for);
    const row = fx.db
      .prepare('SELECT status,blocked_reason FROM scheduled_emails WHERE id=?')
      .get(body.id) as { status: string; blocked_reason: string };
    assert.equal(row.status, 'BLOCKED');
    assert.match(row.blocked_reason, /company\.example does not accept email/);
    assert.equal(fx.sent.length, 0);
    assert.equal(fx.db.prepare('SELECT COUNT(*) FROM email_deliveries').pluck().get(), 0);
    assert.equal(fx.db.prepare('SELECT COUNT(*) FROM email_suppressions').pluck().get(), 0);
    const draft = (await fx.bda('get', url + '/draft').expect(200)).body;
    assert.match(draft.blocked_reason, /does not accept email/);

    fx.hooks.domain = 'mx';
    fx.setNow(slot.scheduled_for + 6 * 60_000);
    await fx.bda('post', url, message).expect(201);
    assert.equal(fx.sent.length, 1);
  } finally {
    fx.dispose();
  }
});
