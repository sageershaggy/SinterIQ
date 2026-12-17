import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { isPersonRecord, modelName, safeCompany, safeText } from '../server/assistant/projections';
import { openDatabase, type DB } from '../server/database';
import { getLead, getProject } from '../server/lead-query';
import type { CriterionResult, User } from '../shared/types';

const at = '2026-12-17T12:00:00.000Z';
const user: User = { id: 1, username: 'viewer', name: 'PrivateViewer', role: 'admin' };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-privacy-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO accounts(id,username,name,password_hash,role,created_at) VALUES
      (1,'viewer','PrivateViewer','','admin','${at}'),
      (2,'owner','PrivateTeam Mate','','researcher','${at}');
    INSERT INTO projects(id,name,trained_revision,active_version,created_at,updated_at)
      VALUES(1,'First',1,1,'${at}','${at}'),(2,'Second',1,1,'${at}','${at}');
    INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by)
      VALUES(1,1,1,'{}','${at}','PrivateTrainer');
    INSERT INTO leads(id,project_id,name,name_key,website,city,industry,country,assigned_to,
      contact_name,contact_role,contact_email,contact_phone,notes,list_data,created_at,updated_at)
      VALUES(1,1,'Example Ltd','example','https://example.org/PrivatePath?PrivateQuery','Lima',
      'Services','Peru',2,'PrivateContact','PrivateRole','PrivateEmail@example.org','9876543210',
      'PrivateNote','{"event":"PrivateList"}','${at}','${at}');
    INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,phone,
      profile_url,source_url,evidence,created_at,created_by)
      VALUES(1,1,'PrivateResearch','research','PrivateJob','other','PrivateOther@example.org',
      '1234567890','https://example.org/PrivateProfile','PrivateSource','PrivateEvidence','${at}','PrivateAuthor');
    INSERT INTO lead_research_citations(project_id,lead_id,field,value,evidence,source_url,created_at,created_by)
      VALUES(1,1,'contact_name','PrivateCited','PrivateCitation','PrivateURL','${at}','PrivateResearcher');
  `);
  const project = getProject(db, 1);
  const lead = () => getLead(db, project, 1);
  return { db, project, lead, read: () => safeCompany(db, project, user, lead()) };
}

const quote = 'We work with clients worldwide.';
const website = {
  id: 'W',
  kind: 'website',
  url: 'https://example.org/about?PrivateToken#PrivateHash',
  content: quote,
};
const rule: CriterionResult = {
  criterion: 'Works worldwide',
  outcome: 'MATCH',
  evidence: 'PrivateNote copied into PrivateReason',
  trigger_quote: quote,
  source_ids: ['W'],
};

function check(
  db: DB,
  criteria: CriterionResult[],
  evidence: unknown[],
  exclusions: CriterionResult[] = [],
) {
  const result = {
    decision: 'QUALIFIED',
    score: 83,
    summary: 'PrivateSummary',
    criteria,
    exclusions,
    outreach: { contact_name: 'PrivateOutreach', call_script: 'PrivateScript' },
  };
  db.prepare(
    `INSERT INTO qualification_runs(id,project_id,lead_id,training_version,lead_revision,
    result_json,evidence_json,provider,model,created_at,created_by)
    VALUES(1,1,1,1,1,?,?,'fixture','fixture',?,'PrivateChecker')`,
  ).run(JSON.stringify(result), JSON.stringify(evidence), at);
  db.exec(`UPDATE leads SET latest_run_id=1,training_version=1,qualified_revision=1
    WHERE project_id=1 AND id=1`);
}

test('only allowed fields leave the company, with the check and human decision kept apart', (t) => {
  const { db, read } = fixture(t);
  check(
    db,
    [{ ...rule, trigger_quote: undefined }],
    [website, { id: 'L', kind: 'provided_list', content: 'PrivateList' }],
    [rule],
  );
  db.exec(`
    INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at)
      VALUES(1,1,2,'PrivateTeam Mate','PrivateComment','${at}');
    INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at)
      VALUES(1,1,'CONNECTED','PrivateCall','PrivateCaller','${at}');
    INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
      from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
      VALUES('a','b',1,'c','[]','PrivateFrom','PrivateSender','PrivateTo','PrivateSubject',
      'PrivateReply','${at}',1,1,'${at}');
    INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES(1,1,'PrivateAddress','PrivateTitle','PrivateBody','SENT','PrivateWriter','${at}');
    INSERT INTO lead_feedback(project_id,lead_id,run_id,verdict,notes,created_by,created_at)
      VALUES(1,1,1,'INCORRECT','PrivateFeedback','PrivateReviewer','${at}');
    INSERT INTO reviews(run_id,decision,notes,created_by,created_at)
      VALUES(1,'NOT_A_TARGET','PrivateReview','PrivateDecider','${at}');
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,reason)
      VALUES(1,1,'ASSIGNED','NOT_A_FIT','PrivateTeam Mate','${at}','Outside scope');
    UPDATE leads SET status='DISQUALIFIED',reviewed=1 WHERE project_id=1 AND id=1;
  `);
  const company = read();
  assert.doesNotMatch(JSON.stringify(company), /private|9876543210|1234567890/i);
  assert.equal(company.name, 'Example Ltd');
  assert.equal(company.website_host, 'example.org');
  assert.equal(company.stage, 'NOT_A_FIT');
  assert.equal(company.owner, 'someone else');
  assert.equal(company.next_step, 'Reopen');
  assert.deepEqual(company.person_decision, { outcome: 'NOT_A_FIT', reason: 'Outside scope' });
  assert.equal(company.check?.recommendation, 'QUALIFIED');
  assert.equal(company.check?.score, 83);
  assert.equal(company.check?.current, true);
  const [must, exclude] = company.check!.rules;
  assert.equal(must.kind, 'must');
  assert.equal(must.quote, null);
  assert.equal(must.page, 'https://example.org/about');
  assert.equal(
    must.explanation,
    'MATCH. The check cites this page, but no exact quote was saved.',
  );
  assert.equal(exclude.kind, 'exclude');
  assert.equal(exclude.quote, quote);
  assert.equal(exclude.page, 'https://example.org/about');
  assert.ok(exclude.explanation.includes(quote));
  db.exec('UPDATE leads SET revision=2 WHERE id=1 AND project_id=1');
  assert.equal(read().check?.current, false);
});

test('names are hidden without damaging ordinary words or family company names', (t) => {
  const { db, project, lead, read } = fixture(t);
  db.exec(`UPDATE accounts SET name='Ali' WHERE id=2;
    UPDATE lead_contacts SET name='Hans Weber' WHERE project_id=1 AND lead_id=1;
    UPDATE leads SET name='Weber Alignment GmbH',website='https://weber.example.org',
      industry='Quality marks' WHERE project_id=1 AND id=1`);
  const content = 'Ali and Hans say quality alignment matters. Ask hans-weber or HANS WEBER.';
  check(db, [{ ...rule, trigger_quote: content }], [{ ...website, content }]);
  const company = read();
  assert.equal(modelName(db, lead()), 'Weber Alignment GmbH');
  assert.equal(safeCompany(db, project, user, lead()).website_host, 'weber.example.org');
  assert.equal(company.industry, 'Quality marks');
  assert.equal(
    company.check!.rules[0].quote,
    '[redacted] and [redacted] say quality alignment matters. Ask [redacted] or [redacted].',
  );
});

test('every citation must resolve to website evidence and the quote must occur on a cited page', (t) => {
  const { db, read } = fixture(t);
  const ids = [[], ['W', 'L'], ['W', 'missing'], ['L'], ['R'], ['C'], ['S'], ['other']];
  check(
    db,
    [
      ...ids.map((source_ids) => ({ ...rule, source_ids })),
      { ...rule, trigger_quote: 'PrivateNote' },
      { ...rule, source_ids: ['other', 'W'] },
    ],
    [
      website,
      { ...website, id: 'L', kind: 'provided_list' },
      { ...website, id: 'R', kind: 'lead_record' },
      { ...website, id: 'C', kind: 'dna_capture' },
      { ...website, id: 'S', kind: 'job_posting' },
      { ...website, id: 'other', content: 'Different' },
    ],
  );
  const rules = read().check!.rules;
  assert.equal(rules.length, ids.length + 2);
  // A quote that is not on the cited page is dropped; the page itself is still named.
  const unquoted = rules.splice(ids.length, 1)[0];
  assert.equal(unquoted.quote, null);
  assert.match(unquoted.explanation, /no exact quote/);
  const wrongPage = rules.splice(ids.length - 1, 1)[0];
  assert.equal(wrongPage.quote, null);
  assert.match(wrongPage.explanation, /no exact quote/);
  for (const result of rules.slice(0, -1)) {
    assert.equal(result.explanation, 'No website proof recorded.');
    assert.equal(result.quote, null);
    assert.equal(result.page, null);
  }
  assert.equal(rules.at(-1)?.quote, quote);
});

test('a research summary is neither a quoted page nor a page citation', (t) => {
  const { db, read } = fixture(t);
  const summary = {
    ...website,
    id: 'R',
    title: 'Details found by research on the company website',
    url: 'https://example.org/',
    content: 'Opportunity (Works worldwide): “' + quote + '”',
  };
  check(
    db,
    [
      { ...rule, source_ids: ['R'] },
      { ...rule, source_ids: ['R'], trigger_quote: undefined },
      { ...rule, source_ids: ['W', 'R'] },
      rule,
    ],
    [summary, website],
  );
  const rules = read().check!.rules;
  for (const result of rules.slice(0, 3)) {
    assert.equal(result.quote, null);
    assert.equal(result.page, null);
    assert.equal(result.explanation, 'No website proof recorded.');
  }
  assert.equal(rules[3].page, 'https://example.org/about');
  assert.equal(rules[3].quote, quote);
});

test('a person stays masked after employer research and later edits until renamed', (t) => {
  const { db, lead, read } = fixture(t);
  db.exec(`
    UPDATE leads SET name='Hannah Weber',contact_name='',revision=3 WHERE project_id=1 AND id=1;
    INSERT INTO lead_research_runs(project_id,lead_id,origin,lead_revision,result_revision,
      summary_json,created_at,created_by) VALUES
      (1,1,'manual',1,2,'{"person_record":true}','${at}','Researcher'),
      (1,1,'qualification',3,3,'{}','2026-12-18','Researcher');
  `);
  assert.ok(isPersonRecord(db, lead()));
  assert.equal(modelName(db, lead()), "Person's record #1");
  assert.equal(read().name, "Person's record #1");
  assert.equal(read().website_host, '');
  db.exec(`
    INSERT INTO lead_field_history(project_id,lead_id,field,previous_value,new_value,origin,changed_at,changed_by)
      VALUES(1,1,'name','Hannah Weber','Example Ltd','person','2026-12-19','Viewer');
    UPDATE leads SET name='Example Ltd',revision=4 WHERE project_id=1 AND id=1;
  `);
  assert.equal(read().name, 'Example Ltd');
  assert.equal(read().website_host, 'example.org');
});

test('chat recommends a first email or brand only for current, qualified, unmailed companies', (t) => {
  const { db, read } = fixture(t);
  check(db, [rule], [website]);
  db.exec(`
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(1,1,'ASSIGNED','QUALIFIED','Viewer','${at}');
    UPDATE leads SET status='QUALIFIED' WHERE project_id=1 AND id=1;
  `);
  for (const brand of [null, 1]) {
    db.prepare('UPDATE leads SET brand_id=? WHERE project_id=1 AND id=1').run(brand);
    assert.equal(read().next_step, brand ? 'Send first email' : 'Choose the brand');
    db.exec('UPDATE leads SET revision=2 WHERE project_id=1 AND id=1');
    assert.match(read().next_step, /check.*again/i);
    db.exec("UPDATE leads SET revision=1,status='NOT_A_TARGET' WHERE project_id=1 AND id=1");
    assert.doesNotMatch(read().next_step, /first email|brand/i);
    db.exec("UPDATE leads SET status='QUALIFIED' WHERE project_id=1 AND id=1");
  }
  db.exec(`INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at)
    VALUES('earlier',1,1,'to@example.com','SENT',1)`);
  assert.doesNotMatch(read().next_step, /first email|brand/i);
  db.exec('UPDATE leads SET brand_id=NULL WHERE project_id=1 AND id=1');
  assert.doesNotMatch(read().next_step, /first email|brand/i);
});

test('person detection includes sparse records and stored contact names even with a website', (t) => {
  const { db, project, lead } = fixture(t);
  assert.equal(isPersonRecord(db, lead()), false);
  for (const record of [
    { ...lead(), name: 'Hannah Weber', website: '', industry: '' },
    { ...lead(), name: 'PRIVATEcontact' },
    { ...lead(), name: 'PrivateResearch' },
    { ...lead(), name: 'PrivateCited' },
  ]) {
    assert.ok(isPersonRecord(db, record));
    assert.equal(modelName(db, record), "Person's record #1");
    const company = safeCompany(db, project, user, record);
    assert.equal(company.name, "Person's record #1");
    assert.equal(company.website_host, '');
    assert.equal(company.check, null);
    assert.equal(company.person_decision, null);
  }
});

test('names and contact details are masked throughout company text, rules, reasons, quotes and URLs', (t) => {
  const { db, read } = fixture(t);
  db.exec(`
    UPDATE lead_contacts SET name='José Núñez' WHERE project_id=1 AND lead_id=1;
    INSERT INTO brands(id,name,created_by,created_at,updated_at)
      VALUES(80,'PrivateTeam Mate Services','a','${at}','${at}');
    UPDATE leads SET name='JOSÉ  NÚÑEZ',city='José Núñez',country='PrivateContact',
      industry='PrivateCited / PrivateTeam Mate',brand_id=80 WHERE project_id=1 AND id=1;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,reason)
      VALUES(1,1,'NEW','NOT_A_FIT','PrivateTeam Mate','${at}',
      'Ask Jose Nunez and PrivateTeam Mate via PrivateReason@example.com or 1234 567 890');
  `);
  const content =
    'Contact José Núñez and PrivateContact at PrivateQuote@example.org or ٩٨٧٦٥٤٣٢١٠.';
  check(
    db,
    [
      {
        ...rule,
        criterion: 'José Núñez PrivateRule@example.org +44 20 7946 0958',
        trigger_quote: content,
      },
    ],
    [
      {
        ...website,
        content,
        url: 'https://PrivateLogin:PrivatePassword@example.org/Jos%C3%A9-N%C3%BA%C3%B1ez?PrivateQuery',
      },
    ],
  );
  const company = read();
  assert.equal(company.name, "Person's record #1");
  assert.equal(company.website_host, '');
  assert.match(company.check!.rules[0].quote!, /Contact/);
  assert.doesNotMatch(JSON.stringify(company), /private|jos|n[uú]ñ|nunez|@|1234|7946|٩٨٧|%/i);
});

test('even company labels and hostnames cannot carry contacts or teammates', (t) => {
  const { db, project, lead } = fixture(t);
  const record = {
    ...lead(),
    website: 'https://privateteam-mate.example.org/',
    name: 'Example Ltd (PrivateResearch, PrivateTeam Mate, PrivateEmail@example.org)',
  };
  assert.doesNotMatch(modelName(db, record), /private/i);
  assert.doesNotMatch(JSON.stringify(safeCompany(db, project, user, record)), /private/i);
  assert.throws(() => safeCompany(db, getProject(db, 2), user, record));
});

test('earlier answers lose Unicode, formatted, plain and URL-encoded contact details', () => {
  for (const detail of [
    'नाम@उदाहरण.भारत',
    'Ａda＠example．org',
    'ada\u200b@example.org',
    'ada+tag@example.org',
    '+٤٤ ٢٠ ٧٩٤٦ ٠٩٥٨',
    '０２０‑７９４６‑０９５８',
    '9876543210',
    '020 7946 0958',
    '１２３４５',
    '98765+43210',
    'example.org/contact?tel=12345',
    'ada&#64;example.org',
    'https://example.org/a%40example.org?tel=1234567890',
  ]) {
    assert.doesNotMatch(safeText(detail), /@|＠|ada|example|नाम|[\p{N}]/iu);
  }
  assert.equal(safeText('12 companies on 2026-12-17'), '12 companies on 2026-12-17');
});

test('a request for research has no stage move and its review notes stay private', (t) => {
  const { db, read } = fixture(t);
  check(db, [rule], [website]);
  db.exec(
    "INSERT INTO reviews(run_id,decision,notes,created_by,created_at) VALUES(1,'NEEDS_REVIEW','PrivateReview','PrivateTeam Mate','2026-12-17')",
  );
  assert.deepEqual(read().person_decision, { outcome: 'NEEDS_REVIEW', reason: '' });
});

test('encoded personal URLs and names written in different forms do not escape through citations', (t) => {
  const { db, read } = fixture(t);
  db.exec("UPDATE accounts SET name='Ada Groß' WHERE id=2");
  const content = 'Ask Ada Groß or ADA-GROSS. More at example.org/?q=PrivateQuery';
  check(
    db,
    [{ ...rule, trigger_quote: content }],
    [
      {
        ...website,
        content,
        url: 'https://PrivateLogin:PrivatePassword@example.org/ada-gro%C3%9F?PrivateToken#PrivateHash',
      },
    ],
  );
  const company = read();
  assert.match(company.check!.rules[0].quote!, /Ask/);
  assert.doesNotMatch(JSON.stringify(company), /private|ada|gro|%/i);
});

test('normal www hosts survive but a quote cannot cut an email in half', (t) => {
  const { db, read } = fixture(t);
  db.exec("UPDATE leads SET website='https://www.example.org/home' WHERE project_id=1 AND id=1");
  const partial = 'Write to PrivateLocal';
  check(
    db,
    [rule, { ...rule, trigger_quote: partial }],
    [
      {
        ...website,
        url: 'https://www.example.org/about?PrivateKey#PrivateFragment',
        content: quote + ' ' + partial + '@example.org',
      },
    ],
  );
  const company = read();
  assert.equal(company.website_host, 'www.example.org');
  assert.equal(company.check!.rules[0].page, 'https://www.example.org/about');
  assert.doesNotMatch(JSON.stringify(company), /private/i);
});

test('review notes copied into the stage reason stay private, a typed reason does not', (t) => {
  const { db, read } = fixture(t);
  check(db, [rule], [website]);
  db.exec(`
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,cause,reason,created_by,created_at)
      VALUES(1,1,'ASSIGNED','NOT_A_FIT','person','Outside our region','Viewer','${at}')`);
  assert.equal(read().person_decision?.reason, 'Outside our region');
  db.exec(`
    INSERT INTO reviews(run_id,decision,notes,created_by,created_at)
      SELECT id,'NOT_A_TARGET','Budget dispute with management','Viewer','${at}' FROM qualification_runs;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,cause,reason,created_by,created_at)
      VALUES(1,1,'ASSIGNED','NOT_A_FIT','person','Budget dispute with management','Viewer','2026-12-18')`);
  assert.deepEqual(read().person_decision, { outcome: 'NOT_A_FIT', reason: '' });
});

test('small-letter names, dotted phone numbers and bare web addresses are hidden', (t) => {
  const { db, read } = fixture(t);
  db.exec(`
    UPDATE accounts SET name='Nimzella' WHERE id=2;
    UPDATE leads SET contact_name='Ravi' WHERE project_id=1 AND id=1;
    INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,source_url,evidence,created_at,created_by)
      VALUES(1,1,'Mark','mark','','other','','','${at}','Viewer');
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,cause,reason,created_by,created_at)
      VALUES(1,1,'ASSIGNED','NOT_A_FIT','person',
        'Ask nimzella or ravi on 212•555•0199 at www.example.org. Mark left a mark.','Viewer','${at}')`);
  const { reason } = read().person_decision!;
  assert.doesNotMatch(reason, /nimzella|ravi|212|0199|www|Mark/);
  assert.match(reason, /left a mark/);
  assert.equal(safeText('Founded 2019, 120 people, 3 sites'), 'Founded 2019, 120 people, 3 sites');
});
