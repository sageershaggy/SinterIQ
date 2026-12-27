import { checkedCompany } from './company-check-fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { AiUnavailable } from '../server/ai-dispatch';
import { factsForWriter, firstEmailAnswerProblems, firstEmailFacts, createFirstEmailWriter } from '../server/first-email-drafts';
import { markQualified, moveStage } from '../server/stages';

const quote = 'We opened a second pump workshop in Leeds in 2026.';
const good = {
  fact_id: 'F1',
  service: 'Website design',
  subject: 'Your second Leeds workshop',
  html: '<p>Hi {{contact_first_name|there}},</p><p>I read that you opened a second pump workshop in Leeds in 2026.</p><p>New customers there may look for you online first. We help with website design for growing firms.</p><p>Would a short note with two ideas be useful?</p>',
};

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-first-email-'));
  const state = {
    answers: [] as unknown[],
    inputs: [] as Array<Record<string, unknown>>,
    during: null as null | (() => void),
    ahead: 0,
  };
  const app = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    runJobs: false,
    clock: () => Date.now() + state.ahead,
    mailDomain: async () => 'mx',
    generate: async (_config: unknown, system: string, input: unknown) => {
      assert.match(system, /prepare a first cold email/);
      state.inputs.push(input as Record<string, unknown>);
      state.during?.();
      const next = state.answers.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  } as never);
  t.after(() => {
    app.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = request.agent(app.app);
  const setup = await agent
    .post('/api/auth/setup')
    .set('Host', 'research.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Mina Manager', username: 'mina', password: 'Disposable-first-email-2026' });
  assert.equal(setup.status, 201, setup.text);
  const created = await agent
    .post('/api/projects')
    .set('Host', 'research.example.com')
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', setup.body.csrf_token)
    .send({ name: 'First emails', website: 'https://example.org' });
  assert.equal(created.status, 201, created.text);
  const p = created.body.id as number;
  const { db } = app;
  const at = new Date().toISOString();
  const rubric = { ...created.body.rubric, categories: [{ name: 'Website design', description: 'Sites' }, { name: 'SEO', description: 'Search' }] };
  db.prepare('UPDATE projects SET rubric_json=?,active_version=1,trained_revision=revision WHERE id=?').run(JSON.stringify(rubric), p);
  db.prepare(
    "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(?,1,1,?,?,'mina')",
  ).run(p, JSON.stringify({ rubric }), at);
  let n = 0;
  /** A company with Company DNA that a person has just marked Qualified. */
  const company = (options: { dna?: boolean; email?: string; via?: string; mark?: boolean } = {}) => {
    const id = 500 + ++n;
    const site = `https://pumps${id}.example`;
    db.prepare(
      `INSERT INTO leads(id,project_id,name,name_key,website,website_key,country,contact_email,contact_name,assigned_to,created_via,created_at,updated_at)
       VALUES(?,?,?,?,?,?,'UK',?,'Dana Prakash',1,?,?,?)`,
    ).run(id, p, 'Pump Company ' + id, 'pump company ' + id, site, `pumps${id}.example`, options.email ?? `dana@pumps${id}.example`, options.via ?? 'manual', at, at);
    const run = db
      .prepare(
        `INSERT INTO qualification_runs(lead_revision,project_id,lead_id,training_version,result_json,evidence_json,provider,model,created_by,created_at)
         VALUES(1,?,?,1,'{}','[]','test','test','mina',?)`,
      )
      .run(p, id, at).lastInsertRowid;
    db.prepare(
      'UPDATE leads SET latest_run_id=?,training_version=1,qualified_revision=revision WHERE id=?',
    ).run(run, id);
    if (options.dna !== false) dna(id, site);
    checkedCompany(db,p,id,options.via==='import'?'proof@workshop.example':undefined);
    if (options.mark !== false) db.transaction(() => markQualified(db, { projectId: p, leadId: id, user: { id: 1, name: 'Mina Manager' } }))();
    return id;
  };
  const dna = (id: number, site: string) => {
    const source = db
      .prepare(
        `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
         VALUES(?,?,'website',?,?,'h',?)`,
      )
      .run(p, id, site + '/news', 'News. ' + quote + ' Call Dana Prakash.', at).lastInsertRowid;
    const run = db
      .prepare(
        `INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
         VALUES(?,?,?,'[]','test','test','mina',?)`,
      )
      .run(p, id, JSON.stringify([source]), at).lastInsertRowid;
    db.prepare(
      `INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json) VALUES(?,1,'growth','They grew in Leeds.',1,?)`,
    ).run(run, JSON.stringify([{ source_id: Number(source), quote }]));
  };
  const job = (id: number) =>
    db.prepare('SELECT state,reason,calls FROM first_email_jobs WHERE lead_id=?').get(id) as { state: string; reason: string; calls: number };
  const draft = (id: number) =>
    db.prepare('SELECT account_id,document_json,ai_unapproved FROM email_drafts WHERE lead_id=?').get(id) as
      | { account_id: number; document_json: string; ai_unapproved: number }
      | undefined;
  const open = (id: number) =>
    agent.get(`/api/projects/${p}/leads/${id}/email/draft`).set('Host', 'research.example.com').set('X-Requested-With', 'Innovista');
  return { p, db, state, company, dna, job, draft, open, tick: app.firstEmails.tick };
}

test('a company a person marks Qualified gets one draft to read, with the quote behind it', async (t) => {
  const f = await fixture(t);
  const id = f.company();
  f.state.answers = [good];
  await f.tick();
  assert.equal(f.job(id).state, 'READY', JSON.stringify(f.job(id)));
  const saved = f.draft(id)!;
  assert.equal(saved.account_id, 1);
  assert.equal(saved.ai_unapproved, 1);
  assert.equal(JSON.parse(saved.document_json).to, `dana@pumps${id}.example`);
  assert.equal(f.db.prepare('SELECT count(*) FROM email_deliveries').pluck().get(), 0, 'nothing is sent');
  assert.doesNotMatch(JSON.stringify(f.state.inputs), /Dana|dana@/, 'no contact detail reaches the AI');
  assert.doesNotMatch(JSON.stringify(f.state.inputs), /They grew in Leeds/, 'only the public quote does');
  const shown = await f.open(id);
  assert.equal(shown.status, 200, shown.text);
  assert.equal(shown.body.first_email.quote, quote);
  assert.equal(shown.body.saved.document.subject, good.subject);
  assert.match(
    f.db.prepare("SELECT title FROM notifications WHERE kind='email'").pluck().get() as string,
    /ready for you to read/,
  );
  await f.tick();
  assert.equal(f.state.inputs.length, 1, 'one call');
  f.db.prepare("UPDATE leads SET country='France' WHERE project_id=? AND id=?").run(f.p, id);
  assert.equal(f.draft(id), undefined);
});

test('no good fact, or two answers that break the rules, means no draft and a reason', async (t) => {
  const f = await fixture(t);
  const none = f.company();
  f.state.answers = [{ fact_id: null }];
  await f.tick();
  assert.equal(f.draft(none), undefined);
  assert.match((await f.open(none)).body.first_email.reason, /good reason to write/);

  const bad = f.company();
  f.state.answers = [
    { ...good, html: good.html.replace('2026', '2019') },
    { ...good, html: good.html + '<p>We also do SEO. Interested?</p>' },
    good,
  ];
  await f.tick();
  assert.deepEqual([f.job(bad).state, f.job(bad).calls], ['NONE', 2]);
  assert.equal(f.draft(bad), undefined);
  assert.match(JSON.stringify(f.state.inputs.at(-1)!.problems), /number/);
  assert.equal(f.state.answers.length, 1, 'never a third call');
});

test('it waits for Company DNA and for the AI, without spending a call', async (t) => {
  const f = await fixture(t);
  const id = f.company({ dna: false });
  await f.tick();
  assert.deepEqual([f.job(id).state, f.state.inputs.length], ['WAITING', 0]);
  f.dna(id, `https://pumps${id}.example`);
  await f.tick();
  assert.equal(f.state.inputs.length, 0, 'not before its time');
  f.state.ahead += 31 * 60_000;
  f.state.answers = [new AiUnavailable('quota_exhausted'), good];
  await f.tick();
  assert.deepEqual([f.job(id).state, f.job(id).calls], ['WAITING', 0]);
  f.state.ahead += 16 * 60_000;
  await f.tick();
  assert.equal(f.job(id).state, 'READY', JSON.stringify(f.job(id)));

  const never = f.company({ dna: false });
  f.state.ahead += 4 * 24 * 60 * 60_000;
  await f.tick();
  assert.match(f.job(never).reason, /three days/);
});

test('a country change during first email generation cancels the answer', async (t) => {
  const f = await fixture(t);
  const id = f.company();
  f.state.answers = [good];
  f.state.during = () =>
    f.db.prepare("UPDATE leads SET country='France' WHERE project_id=? AND id=?").run(f.p, id);
  await f.tick();
  assert.equal(f.state.inputs.length, 1);
  assert.equal(f.draft(id), undefined);
  assert.equal(f.job(id).state, 'NONE');
});

test('an email someone began meanwhile, or a company that is no longer Qualified, is left alone', async (t) => {
  const f = await fixture(t);
  const own = f.company();
  f.state.answers = [good];
  f.state.during = () =>
    f.db
      .prepare(
        "INSERT INTO email_drafts(project_id,lead_id,account_id,revision,document_json,updated_at) SELECT project_id,id,1,1,'{\"subject\":\"Mine\"}','x' FROM leads WHERE id=?",
      )
      .run(own);
  await f.tick();
  assert.equal(JSON.parse(f.draft(own)!.document_json).subject, 'Mine');
  assert.equal(f.job(own).state, 'NONE');

  const moved = f.company();
  f.state.answers = [good];
  f.state.during = () =>
    f.db
      .prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) SELECT project_id,id,'QUALIFIED','NOT_A_FIT',1,'x','x','person','' FROM leads WHERE id=?",
      )
      .run(moved);
  await f.tick();
  assert.equal(f.draft(moved), undefined);

  f.state.during = null;
  const noAddress = f.company({ email: '' });
  await f.tick();
  assert.match(f.job(noAddress).reason, /address/);

  f.state.answers = [good];
  const unconfirmed = f.company({ via: 'import' });
  await f.tick();
  assert.equal(JSON.parse(f.draft(unconfirmed)!.document_json).to, '', 'a person chooses an unconfirmed address');
  assert.equal(f.state.inputs.length, 3, 'the AI is not asked when nobody can be written to');
});

test('Pipeline counts too, while a scheduled email, an archived project or a lost answer ends it', async (t) => {
  const f = await fixture(t);
  const piped = f.company({ mark: false });
  f.db.prepare("UPDATE leads SET status='QUALIFIED' WHERE id=?").run(piped);
  f.db.transaction(() =>
    moveStage(f.db, { projectId: f.p, leadId: piped, to: 'QUALIFIED', from: 'NEW', user: { id: 1, name: 'Mina Manager', role: 'admin' } } as never),
  )();
  f.state.answers = [{ ...good, html: good.html.replace('second pump', '<strong>second</strong> pump') }, good];
  await f.tick();
  assert.equal(f.job(piped).state, 'READY', JSON.stringify(f.job(piped)));
  assert.match(JSON.stringify(f.state.inputs.at(-1)!.problems), /plain text/);
  // Another AI version was written since, so the quote no longer explains the email.
  assert.equal((await f.open(piped)).body.first_email.quote, quote);
  f.db.prepare("UPDATE email_drafts SET document_json=json_set(document_json,'$.html','<p>Other words.</p>') WHERE lead_id=?").run(piped);
  assert.equal((await f.open(piped)).body.first_email, null);

  const lost = f.company();
  f.state.answers = [new AiUnavailable('cancelled'), good];
  await f.tick();
  assert.equal(f.job(lost).state, 'NONE');

  const asked = f.state.inputs.length;
  const planned = f.company();
  f.db.pragma('foreign_keys = OFF');
  const columns = f.db.prepare("SELECT name,type FROM pragma_table_info('scheduled_emails') WHERE \"notnull\"=1 AND dflt_value IS NULL AND pk=0").all() as { name: string; type: string }[];
  const value = (c: { name: string; type: string }) =>
    c.name === 'project_id' ? f.p : c.name === 'lead_id' ? planned : c.type === 'INTEGER' ? 1 : 'x';
  f.db.prepare(`INSERT INTO scheduled_emails(${columns.map((c) => c.name)}) VALUES(${columns.map(() => '?')})`).run(...columns.map(value));
  await f.tick();
  assert.match(f.job(planned).reason, /already scheduled/);

  const shelved = f.company();
  f.db.prepare("UPDATE projects SET archived_at='2026-12-26' WHERE id=?").run(f.p);
  await f.tick();
  assert.match(f.job(shelved).reason, /archived/);
  assert.equal(f.state.inputs.length, asked);
});

test('an answer that rests on a private note stays private, and a restart never asks twice', async (t) => {
  const f = await fixture(t);
  const id = f.company();
  const lead = f.db.prepare('SELECT * FROM leads WHERE id=?').get(id) as never;
  assert.equal(firstEmailFacts(f.db, lead).length, 1);
  const note = f.db
    .prepare("INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'note','internal:lead-notes','They owe us money.','n','x')")
    .run(f.p, id).lastInsertRowid;
  f.db.prepare("UPDATE dna_answers SET evidence_json=json_insert(evidence_json,'$[#]',json(?))").run(JSON.stringify({ source_id: Number(note), quote: 'They owe us money.' }));
  assert.deepEqual(firstEmailFacts(f.db, lead), []);

  f.db.prepare("UPDATE first_email_jobs SET state='WRITING',calls=1,asking=1 WHERE lead_id=?").run(id);
  const other = f.company({ dna: false });
  f.db.prepare("UPDATE first_email_jobs SET state='WRITING' WHERE lead_id=?").run(other);
  createFirstEmailWriter({ db: f.db } as never);
  assert.deepEqual([f.job(id).state, f.job(other).state], ['NONE', 'WAITING']);

  // A company nobody may write to any more does not cost a second call.
  const gone = f.company();
  f.state.answers = [{ ...good, subject: '' }, good];
  f.state.during = () => f.db.prepare('UPDATE leads SET archived_at=? WHERE id=?').run('x', gone);
  f.db.prepare("UPDATE first_email_jobs SET next_at='9' WHERE lead_id=?").run(other);
  await f.tick();
  assert.deepEqual([f.job(gone).state, f.job(gone).calls], ['NONE', 1]);
});

test('the email must state its fact and offer its service', () => {
  const fact = { id: 'F1', question_key: 'growth', source_id: 1, quote, url: '' };
  const check = (answer: object, services: string[]) =>
    firstEmailAnswerProblems({ ...good, ...answer }, { facts: [fact], services, proof: '', company: 'Pump Company' }, { words: 80, subject: 70 });
  assert.deepEqual(check({}, ['Website design', 'SEO']), []);
  assert.equal(check({ subject: 'Quick question', html: '<p>Would you like to chat?</p>' }, ['Website design']).length, 2);
  const seo = { service: 'SEO', html: good.html.replace('website design', 'SEO and a tidy email list') };
  assert.deepEqual(check(seo, ['SEO', 'AI']), [], 'email does not name AI');
  assert.equal(check({ ...seo, html: seo.html.replace('tidy', 'tidy AI') }, ['SEO', 'AI']).length, 1);
  const many = Array.from({ length: 9 }, (_, i) => ({ ...fact, id: 'F' + i, quote: 'The ' + 'x'.repeat(496) }));
  assert.equal(factsForWriter(many).length, 3);
  assert.deepEqual(factsForWriter([{ ...fact, quote: 'Wir haben eine neue Halle in Köln.' }]), [], 'it could not be checked');
});

test('marking a company Qualified again asks for no more than two answers in all', async (t) => {
  const f = await fixture(t);
  const again = (id: number) => {
    f.db.prepare("INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) SELECT project_id,id,'QUALIFIED','ASSIGNED',1,'x','x','person','' FROM leads WHERE id=?").run(id);
    f.db.transaction(() => markQualified(f.db, { projectId: f.p, leadId: id, user: { id: 1, name: 'Mina Manager' } }))();
  };
  const spent = f.company();
  f.state.answers = [{ ...good, subject: '' }, { ...good, subject: '' }];
  await f.tick();
  again(spent);
  assert.deepEqual([f.job(spent).state, f.job(spent).calls], ['NONE', 2]);
  const lost = f.company();
  f.db.prepare("UPDATE first_email_jobs SET state='WRITING',calls=1,asking=1 WHERE lead_id=?").run(lost);
  createFirstEmailWriter({ db: f.db } as never);
  again(lost);
  assert.equal(f.job(lost).state, 'NONE', 'its answer may still arrive');
  const once = f.company();
  f.state.answers = [{ fact_id: null }];
  await f.tick();
  again(once);
  assert.deepEqual([f.job(once).state, f.job(once).calls], ['WAITING', 1]);
  f.db.prepare("UPDATE first_email_jobs SET state='NONE' WHERE lead_id=?").run(once);

  // A service taken out of Training while the AI writes is never offered.
  const dropped = f.company();
  f.state.answers = [good];
  f.state.during = () =>
    f.db.exec(`INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by)
        SELECT project_id,2,revision,json_remove(snapshot_json,'$.rubric.categories[0]'),created_at,created_by FROM training_versions WHERE project_id=${f.p};
      UPDATE projects SET active_version=2 WHERE id=${f.p}`);
  await f.tick();
  assert.equal(f.draft(dropped), undefined);
  assert.match(f.job(dropped).reason, /services/);
});

test('a visit to their website is not an offer of website design', () => {
  const fact = { id: 'F1', question_key: 'growth', source_id: 1, quote, url: '' };
  const check = (offer: string) =>
    firstEmailAnswerProblems(
      { ...good, html: good.html.replace(/website design/i, offer) },
      { facts: [fact], services: ['Website design'], proof: '', company: 'Pump Company' },
      { words: 80, subject: 70 },
    );
  assert.deepEqual(check('a new design for your website'), []);
  assert.deepEqual(check('a visit to your website'), ['Offer the chosen service by name.']);
});

test('the email is judged as its reader gets it, and offers only a service the AI was given', () => {
  const fact = { id: 'F1', question_key: 'growth', source_id: 1, quote, url: '' };
  const check = (answer: object, offered?: string[], company = 'Pump Company') =>
    firstEmailAnswerProblems(
      { ...good, ...answer },
      { facts: [fact], services: ['Website design', 'SEO'], offered, proof: '', company },
      { words: 80, subject: 70 },
    );
  assert.match(check({}, ['SEO'])[0], /copied from services/);
  const named = { html: good.html.replace('growing firms', 'firms like {{company}}') };
  assert.deepEqual(check(named), []);
  assert.match(check(named, undefined, 'Very '.repeat(60) + 'Long')[0], /under 80 words/);
  const hidden = { html: '<p>Hi {{contact_first_name|second workshop Leeds}},</p><p>We do website design. Would a note help?</p>' };
  assert.ok(check(hidden).includes('Say plainly what the chosen fact is.'));
});
