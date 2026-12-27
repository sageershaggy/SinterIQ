import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getProject } from '../server/lead-query';
import { checkImportLead, importLeads } from '../server/lead-import';
import { sweepLibraryJobs } from '../server/lead-library-jobs';
import { date, filters, first, fixture, jobs, line } from './lead-library-fixture';

type Fixture = Awaited<ReturnType<typeof fixture>>;
const path = (id: number) => jobs + '/' + id + '/add';
const leads = '/api/projects/1/leads';
async function add(f: Fixture, id: number, options: object = {}, agent = f.admin, auth = f.auth) {
  const response = await agent
    .post(path(id))
    .set(auth)
    .send({ include_overlaps: false, ...options })
    .expect(202);
  assert.equal(response.body.status, 'ADDING');
  return f.wait(id);
}
async function ready(f: Fixture, options: object = {}, agent = f.admin, auth = f.auth) {
  const job = await f.wait(await f.start(options, agent, auth));
  assert.equal(job.status, 'READY', job.last_error);
  return job.id as number;
}
function summaries(f: Fixture, count: number, assignee?: number) {
  const { db } = f;
  const audits = db
    .prepare(
      "SELECT actor,detail FROM audit_events WHERE project_id=1 AND action IN ('leads.imported','leads.assigned')",
    )
    .all() as { actor: string; detail: string }[];
  assert.equal(audits.length, 1);
  assert.equal(JSON.parse(audits[0].detail).added, count);
  assert.doesNotMatch(JSON.stringify(audits), /Firm|Manager|researcher|@|555|Leeds/);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM project_notifications WHERE project_id=1 AND account_id=1 AND kind='leads_imported'",
      )
      .pluck()
      .get(),
    1,
  );
  if (assignee) {
    const notices = db
      .prepare(
        "SELECT title FROM notifications WHERE project_id=1 AND kind='assignment' AND account_id=?",
      )
      .pluck()
      .all(assignee);
    assert.equal(notices.length, 1);
    assert.match(String(notices[0]), new RegExp(count + ' lead'));
  }
  assert.equal(db.prepare('SELECT count(*) FROM lead_library_candidates').pluck().get(), 0);
}

test('import outcomes retain the input index across a skipped middle duplicate', async (t) => {
  const f = await fixture(t);
  const existing = f.lead('Existing', 'existing.org');
  const rows = ['First', 'Existing', 'Third'].map((name) => {
    const result = checkImportLead({ name });
    assert.ok(result.ok);
    return result.value;
  });
  const result = importLeads(f.db, {
    project: getProject(f.db, 1),
    actor: 'Manager',
    leads: rows,
    onDuplicate: 'skip',
    notes: [],
  });
  const [a, b] = result.created_ids;
  assert.deepEqual(result.outcomes, [
    { index: 0, kind: 'created', lead_id: a },
    { index: 1, kind: 'skipped', lead_id: existing, reason: 'Duplicate' },
    { index: 2, kind: 'created', lead_id: b },
  ]);
  assert.equal(
    f.db.prepare('SELECT name FROM leads WHERE project_id=1 AND id=?').pluck().get(b),
    'Third',
  );
});

test('Add validates, maps, assigns and redacts library rows, then continues at the committed byte', async (t) => {
  const f = await fixture(t);
  const { db } = f;
  const bda = await f.person('researcher');
  db.exec(`INSERT INTO workspace_apollo_contacts(company_name,name_key,website_key,contact_name,contact_key,created_at)
    VALUES('Firm 1','firm 1','example1.org','Unasked','unasked','then');
    INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('ria@firm.org','stop','then');
    INSERT INTO email_bounces(recipient,source,created_at) VALUES('ria@firm.org','SMTP','then');`);
  const one = line(1, {
    lead_quality: '2 - good',
    priority: 'B - high',
    industry: '',
    category: 'Hardware',
    size: '10-20',
    contact_name: 'Ria Stone',
    contact_email: 'ria@firm.org',
    contact_mobile: '+44 203 555 4555',
    contact_linkedin: 'linkedin.com/in/ria',
    company_email: 'desk@firm.org',
    company_phone: '+44 203 555 4666',
    company_linkedin: 'https://linkedin.com/company/firm',
    address: '42 South Street',
    region: 'North',
    revenue: '$5M',
    founded: '2004',
    sources: 'Directory',
  });
  const two = line(2, {
    contact_phone: '123',
    company_email: 'bad',
    company_phone: '123',
    address: '<bad>',
    company_linkedin: 'https://bad.org',
    sources: 'person@firm.org',
  });
  f.file('uk', [one, two, line(3)]);
  await bda.agent
    .post(jobs)
    .set(bda.auth)
    .send({ ...filters, assign_to: bda.id })
    .expect(403);
  const id = await ready(f, {
    target: 2,
    lane: 'Partner Tech',
    channel: 'Event',
    assign_to: bda.id,
  });
  const body = { include_overlaps: false };
  await bda.agent.post(path(id)).set(bda.auth).send(body).expect(403);
  await f.admin
    .post(path(id).replace('/1/lead-library', '/2/lead-library'))
    .set(f.auth)
    .send(body)
    .expect(404);
  const job = await add(f, id);
  assert.equal(job.status, 'DONE', job.last_error);
  assert.equal(job.added, 2);
  assert.equal(job.blocked_contacts, 1);
  await f.admin.post(path(id)).set(f.auth).send(body).expect(409);
  summaries(f, 2, bda.id);
  const [row, bad] = db
    .prepare('SELECT * FROM leads WHERE project_id=1 ORDER BY id')
    .all() as Record<string, string>[];
  assert.equal(row.name, 'Firm 1');
  assert.equal(row.website, 'https://example1.org/');
  assert.equal(row.country, 'UK');
  assert.equal(row.city, 'Leeds');
  assert.equal(row.industry, 'Hardware');
  assert.equal(row.employee_count, '10-20');
  assert.equal(row.contact_name, 'Ria Stone');
  assert.equal(row.contact_role, 'Owner');
  assert.equal(row.contact_email, 'ria@firm.org');
  assert.equal(row.contact_phone, '+44 203 555 4555');
  assert.equal(row.company_email, 'desk@firm.org');
  assert.equal(row.company_phone, '+44 203 555 4666');
  assert.equal(row.company_linkedin, 'https://linkedin.com/company/firm');
  assert.equal(row.address, '42 South Street');
  assert.equal(row.notes, '');
  assert.equal(row.intake_channel, 'database');
  assert.equal(row.intake_detail, 'Lead Library · Web');
  assert.equal(row.lane, 'Partner Tech');
  assert.equal(row.channel, 'Event');
  assert.equal(Number(row.assigned_to), bda.id);
  assert.deepEqual(JSON.parse(row.list_data), {
    'Lead quality': 'Q2',
    Priority: 'B',
    Sources: 'Directory',
    Region: 'North',
    Revenue: '$5M',
    Founded: '2004',
  });
  for (const key of [
    'company_phone',
    'company_email',
    'company_linkedin',
    'contact_email',
    'contact_phone',
    'address',
  ])
    assert.equal(bad[key], '');
  assert.doesNotMatch(bad.list_data, /@/);
  assert.deepEqual(
    db.prepare('SELECT profile_url FROM lead_contacts WHERE project_id=1').pluck().all(),
    ['https://linkedin.com/in/ria'],
  );
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM lead_field_history WHERE project_id=1 AND field='company_email' AND origin='import'",
      )
      .get(),
  );
  assert.equal(
    db.prepare('SELECT companies_added FROM lead_library_usage WHERE account_id=1').pluck().get(),
    2,
  );
  assert.deepEqual(
    db
      .prepare(
        'SELECT company_id,lead_id FROM lead_library_ledger WHERE project_id=1 AND job_id=? ORDER BY company_id',
      )
      .all(id),
    [
      { company_id: 'C1', lead_id: row.id },
      { company_id: 'C2', lead_id: bad.id },
    ],
  );
  const next = await f.wait(await f.start({ target: 1 }));
  assert.equal(next.preview[0].name, 'Firm 3');
  assert.equal(f.calls[1].range, 'bytes=' + Buffer.byteLength(first + one + two) + '-');
  await add(f, next.id);
  const list = (await f.admin.get(leads + '?library_job=' + id).expect(200)).body;
  assert.equal(list.total, 2);
  assert.equal(list.leads[0].stage, 'ASSIGNED');
  assert.match(JSON.stringify(list), /@firm\.org/, 'a Manager sees them before the check');
  assert.equal((await f.admin.get(leads + '?library_job=' + id + '&q=Firm%203')).body.total, 0);
  await f.admin
    .delete(leads + '/' + row.id + '/contact')
    .set(f.auth)
    .expect(200);
  assert.equal(
    db.prepare('SELECT company_email FROM leads WHERE project_id=1 AND id=?').pluck().get(row.id),
    '',
  );
  // The primary contact and named people have independent erasure actions.
  await f.admin
    .delete(leads + '/' + row.id + '/contacts')
    .set(f.auth)
    .expect(200);
  assert.equal(
    db.prepare('SELECT count(*) FROM lead_contacts WHERE project_id=1').pluck().get(),
    0,
  );
  for (const table of ['email_bounces', 'email_suppressions'])
    assert.ok(db.prepare('SELECT 1 FROM ' + table + " WHERE recipient='ria@firm.org'").get());
});

test('website only gets FINDING, merge retains both IDs and deletion leaves tombstones', async (t) => {
  const f = await fixture(t);
  const options = { contact: 'website_only' };
  f.file(
    'uk',
    [1, 2].map((i) => line(i, { contact_email: '', contact_title: '' })),
    'uk',
    false,
  );
  const id = await ready(f, options);
  const job = await add(f, id);
  assert.equal(job.added, 2, job.last_error);
  const [keep_id, drop_id] = f.db
    .prepare("SELECT id FROM leads WHERE project_id=1 AND contact_status='FINDING'")
    .pluck()
    .all();
  const queued = () => f.db.prepare("SELECT lead_id FROM contact_find_tasks WHERE project_id=1 AND status='QUEUED' ORDER BY lead_id").pluck().all();
  assert.deepEqual(queued(), [keep_id, drop_id]);
  await f.admin
    .post('/api/projects/1/duplicates/merge')
    .set(f.auth)
    .send({ keep_id, drop_id, confirm: true })
    .expect(200);
  const ledger = () =>
    f.db.prepare('SELECT lead_id FROM lead_library_ledger WHERE project_id=1').pluck().all();
  assert.deepEqual(ledger(), [keep_id, keep_id]);
  assert.equal((await f.admin.get(leads + '?library_job=' + id)).body.total, 1);
  await f.admin
    .delete(leads + '/' + keep_id)
    .set(f.auth)
    .expect(200);
  assert.deepEqual(ledger(), [null, null]);
  assert.deepEqual(queued(), []);
  const again = await f.wait(await f.start({ ...options, quality: [1] }));
  assert.equal(again.deleted_before, 2);
  assert.equal(again.fresh, 0);
});

test('merge detaches reserved domains and keeps completed and in-flight task history', async (t) => {
  const f = await fixture(t);
  const keep_id = f.lead('Keep', 'keep.org');
  const drop_id = f.lead('Drop', 'drop.org');
  for (const [domain, status] of [
    ['old.org', 'FOUND'],
    ['drop.org', 'READING'],
  ]) {
    const task = f.db
      .prepare('INSERT INTO contact_find_tasks(project_id,lead_id,status) VALUES(1,?,?)')
      .run(drop_id, status).lastInsertRowid;
    f.db.prepare('INSERT INTO contact_find_sites VALUES(?,123,1,?,?)').run(domain, drop_id, task);
  }
  await f.admin
    .post('/api/projects/1/duplicates/merge')
    .set(f.auth)
    .send({ keep_id, drop_id, confirm: true })
    .expect(200);
  assert.deepEqual(
    f.db.prepare('SELECT * FROM contact_find_sites ORDER BY domain').all(),
    ['drop.org', 'old.org'].map((domain) => ({
      domain,
      started_at: 123,
      source_project: null,
      source_lead: null,
      task_id: null,
    })),
  );
  assert.deepEqual(
    f.db
      .prepare('SELECT status FROM contact_find_tasks WHERE project_id=1 AND lead_id=? ORDER BY id')
      .pluck()
      .all(keep_id),
    ['FOUND', 'FAILED'],
  );
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
});

test('Manager preview and Add protect Won overlaps hidden from the BDA starter', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  for (const i of [1, 2]) {
    const lead = f.lead('Other ' + i, 'example' + i + '.org', 3);
    f.db
      .prepare(
        `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
        VALUES(3,?,'PROPOSAL','WON','Manager',?)`,
      )
      .run(lead, date);
  }
  f.file('uk', [line(1), line(2)]);
  const id = await ready(f, {}, bda.agent, bda.auth);
  const url = jobs + '/' + id + '/preview';
  const include = { include_overlaps: true };
  const allowed = { ...include, overlap_exceptions: ['C2'] };
  await bda.agent.post(url).set(bda.auth).send(allowed).expect(403);
  const protectedOnly = (await f.admin.post(url).set(f.auth).send(include).expect(200)).body;
  assert.equal(protectedOnly.eligible, 0);
  assert.equal(protectedOnly.qualification_estimate.count, 0);
  assert.deepEqual(protectedOnly.preview, []);
  assert.equal(protectedOnly.overlap.details[0].projects[0].won, true);
  const preview = (await f.admin.post(url).set(f.auth).send(allowed).expect(200)).body;
  assert.equal(preview.eligible, 1);
  assert.equal(preview.qualification_estimate.count, 1);
  assert.equal(preview.preview[0].name, 'Firm 2');
  assert.equal((await f.wait(id)).include_overlaps, false);
  assert.equal((await add(f, id, allowed)).added, 1);
  assert.deepEqual(
    f.db.prepare('SELECT company_id FROM lead_library_ledger WHERE project_id=1').pluck().all(),
    ['C2'],
  );
  assert.equal(
    f.db
      .prepare('SELECT companies_added FROM lead_library_usage WHERE account_id=?')
      .pluck()
      .get(bda.id),
    1,
  );
});

test('including overlaps revisits a skipped company before the fresh-only cursor', async (t) => {
  const f = await fixture(t);
  f.lead('Other', 'example1.org', 2);
  f.file('uk', [line(1), line(2), line(3)]);
  const id = await ready(f, { target: 1 });
  assert.equal((await add(f, id)).added, 1);
  const include = { include_overlaps: true };
  const next = await ready(f, { ...include, target: 1 });
  assert.equal((await f.wait(next)).preview[0].name, 'Firm 1');
  assert.equal((await add(f, next, include)).added, 1);
  assert.deepEqual(
    f.db
      .prepare('SELECT company_id FROM lead_library_ledger WHERE project_id=1 ORDER BY job_id')
      .pluck()
      .all(),
    ['C2', 'C1'],
  );
});

test('Add applies the overlap switch and protects visible Won, sales and opt-out rows unless individually allowed', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  for (const i of [1, 2, 3, 4, 5, 6]) {
    const pid = i === 1 ? 3 : 2;
    const lead = f.lead('Other ' + i, 'example' + i + '.org', pid);
    if ([3, 4, 6].includes(i))
      f.db
        .prepare(
          `INSERT INTO lead_status_events
     (project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(2,?,'REPLIED',?,'Manager',?)`,
        )
        .run(lead, i === 4 ? 'PROPOSAL' : 'WON', date);
  }
  f.db.exec(
    "INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('block@firm.org','stop','then')",
  );
  f.file(
    'uk',
    [1, 2, 3, 4, 5, 6, 7].map((i) => line(i, i === 5 ? { contact_email: 'block@firm.org' } : {})),
  );
  const id = await ready(f, {}, bda.agent, bda.auth);
  const preview = await f.wait(id, bda.agent);
  assert.doesNotMatch(JSON.stringify(preview), /Hidden|Other 1|company_id/);
  assert.equal(preview.overlap.hidden, 1);
  const options = { include_overlaps: true, overlap_exceptions: ['C6'] };
  await bda.agent.post(path(id)).set(bda.auth).send(options).expect(403);
  assert.equal((await f.wait(id)).overlap.details.at(-1).company_id, 'C6');
  const result = await add(f, id, options);
  assert.equal(result.added, 4, result.last_error);
  assert.equal(result.skipped, 3);
  assert.deepEqual(
    f.db
      .prepare('SELECT company_id FROM lead_library_ledger WHERE project_id=1 ORDER BY company_id')
      .pluck()
      .all(),
    ['C1', 'C2', 'C6', 'C7'],
  );
  assert.equal(f.db.prepare('SELECT account_id FROM lead_library_usage').pluck().get(), bda.id);
  const next = await ready(f, { quality: [1], include_overlaps: true });
  const excluded = await add(f, next, { include_overlaps: false, overlap_exceptions: ['C3'] });
  assert.equal(excluded.added, 0);
  assert.equal(excluded.skipped, 3);
});

test('Add checks the live ledger, duplicates, ambiguous matches and new overlaps', async (t) => {
  const f = await fixture(t);
  f.file(
    'uk',
    [1, 2, 3, 4, 5].map((i) => line(i)),
  );
  const job = await ready(f);
  f.ledger(1, 'C1');
  f.lead('Firm 2', 'newsite.org');
  f.lead('Unrelated', 'example2.org');
  f.lead('Firm 3', 'other.org');
  f.lead('Elsewhere', 'example4.org', 2);
  const end = await add(f, job);
  assert.equal(end.added, 1, end.last_error);
  assert.equal(end.ambiguous, 1);
  assert.equal(end.deleted_before, 1);
  assert.equal(end.already_in_project, 2);
  assert.deepEqual(
    f.db
      .prepare('SELECT company_id FROM lead_library_ledger WHERE project_id=1 AND job_id=?')
      .pluck()
      .all(job),
    ['C5'],
  );
});

const many = () => Array.from({ length: 502 }, (_, i) => line(i + 1));
test('a failed ledger write rolls back only its chunk and a fresh search skips all committed rows', async (t) => {
  const f = await fixture(t);
  f.file('uk', many());
  const bda = await f.person('researcher');
  const job = await ready(f, { target: 502, assign_to: bda.id });
  f.db
    .exec(`CREATE TRIGGER fail_ledger BEFORE INSERT ON lead_library_ledger WHEN NEW.company_id='C502'
 BEGIN SELECT RAISE(ABORT,'private data'); END;`);
  const result = await add(f, job);
  assert.equal(result.status, 'FAILED');
  assert.doesNotMatch(result.last_error, /private data/);
  assert.equal(result.added, 500);
  summaries(f, 500, bda.id);
  for (const table of ['leads', 'lead_library_ledger', 'lead_status_events'])
    assert.equal(
      f.db
        .prepare('SELECT count(*) FROM ' + table + ' WHERE project_id=1')
        .pluck()
        .get(),
      500,
    );
  assert.equal(f.db.prepare('SELECT companies_added FROM lead_library_usage').pluck().get(), 500);
  assert.equal(
    f.db.prepare('SELECT rows_read FROM lead_library_cursors WHERE project_id=1').pluck().get(),
    500,
  );
  f.db.exec('DROP TRIGGER fail_ledger');
  const next = await f.wait(await f.start({ quality: [1] }));
  assert.equal(next.already_in_project, 500);
  assert.equal(next.fresh, 2);
  assert.equal((await add(f, next.id)).added, 2);
});

for (const mode of ['membership', 'allowance', 'rules']) {
  test('two chunks recheck ' + mode + ' and send only one summary', async (t) => {
    const f = await fixture(t);
    const bda = await f.person('researcher');
    f.file('uk', many());
    f.db.exec("INSERT OR REPLACE INTO settings VALUES('workspace_time_zone','Asia/Dubai')");
    if (mode === 'rules')
      await f.admin
        .post('/api/projects/1/assignment-rules')
        .set(f.auth)
        .send({
          name: 'UK rule',
          conditions: { country: 'UK' },
          target_type: 'person',
          target_account_id: bda.id,
        })
        .expect(201);
    const id = await ready(f, { target: 502 }, bda.agent, bda.auth);
    if (mode !== 'rules')
      f.db
        .exec(`CREATE TRIGGER after_chunk AFTER UPDATE OF added ON lead_library_jobs WHEN NEW.added=500
       BEGIN ${mode === 'membership' ? 'DELETE FROM project_members WHERE project_id=1 AND account_id=NEW.started_by' : "INSERT OR REPLACE INTO settings VALUES('lead_library_bda_daily_cap','500')"}; END;`);
    const res = await add(f, id, {}, bda.agent, bda.auth);
    const count = mode === 'rules' ? 502 : 500;
    assert.equal(res.status, mode === 'rules' ? 'DONE' : 'FAILED', res.last_error);
    assert.equal(res.added, count, res.last_error);
    if (mode !== 'rules')
      assert.match(res.last_error, mode === 'membership' ? /access/ : /allowance/);
    summaries(f, count, mode === 'rules' ? bda.id : undefined);
    assert.deepEqual(f.db.prepare('SELECT * FROM lead_library_usage').all(), [
      { account_id: bda.id, day: '2026-12-20', companies_added: count },
    ]);
  });
}

test('a stale assignee stops Add, restart fails interrupted Add and each job concludes once', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  f.file('uk', [line(1)]);
  const id = await ready(f, { assign_to: bda.id });
  f.db.exec('DELETE FROM project_members WHERE project_id=1');
  const failed = await add(f, id);
  assert.equal(failed.status, 'FAILED');
  assert.match(failed.last_error, /assignment/);
  summaries(f, 0);
  const interrupted = await ready(f);
  f.db
    .prepare("UPDATE lead_library_jobs SET status='ADDING' WHERE project_id=1 AND id=?")
    .run(interrupted);
  for (let i = 0; i < 2; i++) sweepLibraryJobs(f.db, Date.parse(date), true);
  assert.match((await f.wait(interrupted)).last_error, /restarted/);
  assert.equal(
    f.db
      .prepare("SELECT count(*) FROM audit_events WHERE project_id=1 AND action='leads.imported'")
      .pluck()
      .get(),
    2,
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_library_candidates').pluck().get(), 0);
});

test('automatic library sharing leaves unchecked companies in the pool without assignment notices', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  f.file('uk', [line(1), line(2)]);
  const job = await add(f, await ready(f, { target: 2, assign_mode: 'even' }));
  assert.equal(job.added, 2, job.last_error);
  assert.equal(f.db.prepare('SELECT count(*) FROM leads WHERE project_id=1 AND assigned_to IS NOT NULL')
    .pluck().get(), 0);
  summaries(f, 2);
  assert.equal(f.db.prepare("SELECT count(*) FROM notifications WHERE project_id=1 AND kind='assignment' AND account_id=?")
    .pluck().get(bda.id), 0);
});

test('including overlaps respects the target and leaves unprocessed fresh rows for the next job', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  f.lead('Other', 'example1.org', 2);
  f.file('uk', [line(1), line(2), line(3)]);
  const options = { target: 2, assign_to: bda.id };
  const id = await ready(f, options);
  const job = await add(f, id, { include_overlaps: true });
  assert.equal(job.added, 2, job.last_error);
  summaries(f, 2, bda.id);
  const next = await f.wait(await f.start(options));
  assert.equal(next.preview[0].name, 'Firm 3');
  assert.equal(next.fresh, 1);
  await f.cancel(next.id);
});
