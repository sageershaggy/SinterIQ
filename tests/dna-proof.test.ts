import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { nbaFixture } from './nba-fixture';
import { runDna } from '../server/dna';
import { reportsCapture } from '../server/capture-rule';
import { currentOwnPages, findQuote } from '../server/dna-proof';
import { dnaFieldValues } from '../server/dna-fields';
import { verifiedFactsForLead } from '../server/brand-voice';
import { applyMerge, mergeContext } from '../server/email-blocks';
import { draftMessage } from '../server/whatsapp';
import { websiteIssues } from '../server/website-moves';
import { firstEmailFacts } from '../server/first-email-drafts';
import { leadEmailEvidence } from '../server/compose';
import { DNA_NOT_FOUND } from '../shared/dna';
import type { Generate, GenerationConfig } from '../server/ai';
import type { Lead, Project } from '../shared/types';
import { hash } from '../server/database';

const website = 'https://harbour-pumps.example';
const pageText = 'We repair centrifugal pumps for food factories. Our workshop opened in 2011.';
const repair = 'We repair centrifugal pumps for food factories.';
const opened = 'Our workshop opened in 2011.';
const config: GenerationConfig = {
  provider: 'gemini', preset: 'gemini', model: 'test', api_key: 'fake', base_url: '', source: 'test',
};
type Quote = { source_id: number; quote: string };

function fixture(t: TestContext) {
  const f = nbaFixture(t, {});
  const { db } = f;
  f.lead(1, 'NEW');
  db.prepare('UPDATE leads SET website=? WHERE id=1').run(website);
  const lead = () => db.prepare('SELECT * FROM leads WHERE id=1').get() as Lead;
  const source = (kind: string, url: string, text: string, days = 0) => {
    const at = new Date(Date.now() - days * 86_400_000).toISOString();
    db.prepare('UPDATE dna_sources SET superseded_at=? WHERE kind=? AND url=?').run(at, kind, url);
    return Number(
      db
        .prepare(
          `INSERT INTO dna_sources(project_id,lead_id,kind,url,title,page_kind,text,content_hash,http_status,fetched_at)
           VALUES(1,1,?,?,?,'home',?,?,200,?)`,
        )
        .run(kind, url, kind, text, hash(text), at).lastInsertRowid,
    );
  };
  let calls = 0;
  let prompt = '';
  const ask = async (answer: string, evidence: Quote[], websiteIssue?: string) => {
    const generate: Generate = async (_c, system, input) => {
      calls++;
      prompt = system;
      const { questions } = input as { questions: { key: string }[] };
      return { answers: questions.map((q) => ({ key: q.key, answer, found: true, evidence })) };
    };
    const run = await runDna(db, 1, 1, { id: 1, name: 'Manager' }, { generate, config, websiteIssue });
    return run.answers.find((a) => a.question_key === 'who')!;
  };
  const drafted = () =>
    leadEmailEvidence(db, db.prepare('SELECT * FROM projects WHERE id=1').get() as Project, lead());
  return { db, lead, source, ask, drafted, calls: () => calls, prompt: () => prompt };
}

test('every quote behind an answer must be real, not just one of them', async (t) => {
  const { source, ask } = fixture(t);
  const id = source('website', website + '/', pageText);
  const answer = 'They repair pumps in a workshop open since 2011.';
  const kept = await ask(answer, [{ source_id: id, quote: repair }, { source_id: id, quote: opened }]);
  assert.deepEqual([kept.found, kept.answer, kept.evidence.length], [true, answer, 2]);
  for (const bad of [
    { source_id: id, quote: 'Our workshop has forty engineers.' },
    { source_id: id + 999, quote: opened },
    { source_id: 0, quote: opened },
    { source_id: id, quote: '' },
  ]) {
    const lost = await ask(answer, [{ source_id: id, quote: repair }, bad]);
    assert.deepEqual([lost.found, lost.answer, lost.evidence], [false, DNA_NOT_FOUND, []], JSON.stringify(bad));
  }
  // The eleventh quote is not stored, but it has to be real as well.
  const many = Array.from({ length: 10 }, () => ({ source_id: id, quote: repair }));
  assert.equal((await ask(answer, [...many, { source_id: id, quote: 'Never said.' }])).found, false);
});

test('only a current page of the company website proves an answer', async (t) => {
  const { db, source, ask, calls } = fixture(t);
  const other = 'They repair pumps, says another source here.';
  const helpers = [
    source('list', 'internal:list', other),
    source('note', 'internal:company-record', other),
    source('signal', 'https://jobs.example/1', other),
    source('search', 'internal:search-run:1', other),
    source('capture', website + '/', other, 90),
  ];
  // With no page that could prove anything, no AI is paid for.
  assert.equal((await ask('They repair pumps.', [{ source_id: helpers[0], quote: other }])).found, false);
  assert.equal(calls(), 0);
  const id = source('website', website + '/', pageText);
  for (const helper of helpers)
    assert.equal((await ask('They repair pumps.', [{ source_id: helper, quote: other }])).found, false);
  // Beside a real page they may stay.
  const both = await ask('They repair pumps.', [
    { source_id: helpers[0], quote: other },
    { source_id: id, quote: repair },
  ]);
  assert.equal(both.found, true);
  // A page of another site, a page last read long ago and a refused website prove nothing.
  const foreign = source('website', 'https://elsewhere.example/', pageText);
  assert.equal((await ask('They repair pumps.', [{ source_id: foreign, quote: repair }])).found, false);
  assert.equal(
    (await ask('They repair pumps.', [{ source_id: id, quote: repair }], websiteIssues.refuse)).found,
    false,
  );
  db.prepare('UPDATE dna_sources SET fetched_at=? WHERE id=?')
    .run(new Date(Date.now() - 31 * 86_400_000).toISOString(), id);
  assert.equal((await ask('They repair pumps.', [{ source_id: id, quote: repair }])).found, false);
});

test('a website that cannot be read now never replaces good DNA with nothing', async (t) => {
  const { db, source, ask, calls } = fixture(t);
  const id = source('website', website + '/', pageText);
  const own = [{ source_id: id, quote: repair }];
  const runs = () => db.prepare('SELECT count(*) FROM dna_runs').pluck().get();
  await ask('They repair pumps.', own);
  for (const issue of [websiteIssues.unreachable, websiteIssues.robots, websiteIssues.short, websiteIssues.ask])
    await assert.rejects(ask('They repair pumps.', own, issue), { status: 422, message: /saved Company DNA was kept/ });
  db.prepare("UPDATE dna_sources SET fetched_at='2026-01-01T00:00:00.000Z'").run();
  await assert.rejects(ask('They repair pumps.', own), { status: 422 });
  assert.deepEqual([runs(), calls()], [1, 1]);
  // Answers about the site of an earlier address are not worth keeping.
  db.prepare("UPDATE leads SET website='https://another.example' WHERE id=1").run();
  assert.equal((await ask('They repair pumps.', own, websiteIssues.unreachable)).found, false);
  assert.equal(runs(), 2);
  // Nothing to lose: the empty result is saved as before.
  assert.equal((await ask('They repair pumps.', own, websiteIssues.unreachable)).found, false);
  assert.equal(runs(), 3);
});

test('a parked or hacked website does replace the DNA', async (t) => {
  const { source, ask } = fixture(t);
  const id = source('website', website + '/', pageText);
  await ask('They repair pumps.', [{ source_id: id, quote: repair }]);
  assert.equal((await ask('They repair pumps.', [], websiteIssues.refuse)).found, false);
});

test('a quote counts wherever it stands on the company website now', async (t) => {
  const { db, lead, source } = fixture(t);
  const home = source('website', website + '/', pageText);
  const about = source('website', website + '/about', 'About us. Our  WORKSHOP opened in 2011.');
  assert.equal(findQuote(db, lead(), opened)?.id, home);
  assert.equal(findQuote(db, lead(), opened, about)?.id, about, 'the cited page comes first');
  assert.equal(findQuote(db, lead(), repair, about)?.id, home, 'a cited page without it does not count');
  assert.equal(findQuote(db, lead(), 'We never said this.', home), undefined);
  source('list', 'internal:list', 'Listed in the pump guide.');
  assert.equal(findQuote(db, lead(), 'Listed in the pump guide.'), undefined);
});

test('a quote with our own marks is compared with the page screened the same way', async (t) => {
  const { db, lead, source, ask, drafted } = fixture(t);
  db.prepare("UPDATE leads SET contact_name='Dana Prakash' WHERE id=1").run();
  const text = 'Dana Prakash leads our pump workshop. Call +971 4 555 0101 for repairs.';
  const id = source('website', website + '/', text);
  const answer = 'They run a pump workshop.';
  // The AI only sees the screened page, so this is how it quotes it.
  const marked = '[redacted] leads our pump workshop.';
  const kept = await ask(answer, [{ source_id: id, quote: marked }]);
  assert.deepEqual([kept.found, kept.evidence[0].quote], [true, marked]);
  assert.equal(findQuote(db, lead(), marked)?.id, id);
  assert.ok(drafted().profile.includes(answer));
  // Read again: still there. The email writer never gets the mark itself.
  source('website', website + '/', 'Welcome. ' + text);
  assert.ok(drafted().profile.includes(answer));
  assert.deepEqual(firstEmailFacts(db, lead()), []);
  assert.equal(findQuote(db, lead(), '[redacted] leads our garden shop.'), undefined);
  assert.equal(findQuote(db, lead(), '[redacted]'), undefined);
  // A mark is ours. An answer that repeats or reports one is not kept.
  for (const bad of ['The page shows [redacted] in place of a name.', 'Call them on +971 4 555 0199.'])
    assert.equal((await ask(bad, [{ source_id: id + 1, quote: marked }])).found, false, bad);
});

test('everything that goes out uses only answers that stand on the website now', async (t) => {
  const { db, lead, source, ask } = fixture(t);
  const id = source('website', website + '/', pageText);
  const answer = 'Harbour repairs centrifugal pumps.';
  await ask(answer, [{ source_id: id, quote: repair }]);
  const project = db.prepare('SELECT * FROM projects WHERE id=1').get() as Project;
  const merged = (text: string) => applyMerge(text, mergeContext(db, lead(), 'Mina'));
  const uses = () => [
    Object.values(dnaFieldValues(db, 1, 1)).includes(answer),
    verifiedFactsForLead(db, project, lead()).includes(answer),
    draftMessage(db, project, lead(), { id: 1, name: 'Mina' }).includes(answer),
    merged('{{dna_who}}').merged === answer,
  ];
  assert.deepEqual(uses(), [true, true, true, true]);
  source('website', website + '/', 'We now sell only garden furniture.');
  assert.deepEqual(uses(), [false, false, false, false]);
  // As for any missing value: the fallback, or a field that is reported and stops the email.
  assert.equal(merged('You {{dna_who|make things}}.').merged, 'You make things.');
  assert.deepEqual([...merged('You {{dna_who}}.').missing], ['dna_who']);
});

test('an answer that takes the capture for a fault is not kept', async (t) => {
  const { source, ask, prompt } = fixture(t);
  const id = source('website', website + '/', pageText);
  const evidence = [{ source_id: id, quote: repair }];
  const lost = await ask('They repair pumps. The figures on the home page still show zero.', evidence);
  assert.deepEqual([lost.found, lost.answer, lost.evidence], [false, DNA_NOT_FOUND, []]);
  assert.equal((await ask('They repair pumps with zero downtime for factories.', evidence)).found, true);
  assert.doesNotMatch(prompt(), /placeholder text still showing/);
  assert.match(prompt(), /Counters at zero, unfilled template fields, loading text/);
  assert.match(prompt(), /Marks such as \[redacted\] are ours/);
});

test('the guard knows the plain cases and leaves ordinary business words alone', () => {
  for (const fault of [
    'The figures on the home page show zero.',
    'Its counters are still at 0+.',
    'The statistics section displays 0 completed projects.',
    'The home page shows "0" for years of experience.',
    'It lists 0 Happy Clients and 0+ Years of Experience.',
    'Placeholder text still shows on the services page.',
    'Some sections still contain lorem ipsum.',
    'The projects page only says "Loading".',
    'Loading text appears where the products should be.',
    'The page asks visitors to enable JavaScript.',
    'A cookie notice covers the page.',
    'Several images are missing from the gallery.',
    'The heading still shows {{company_name}}.',
    'Loading...',
    'The contact line reads [redacted].',
  ])
    assert.equal(reportsCapture(fault), true, fault);
  for (const fine of [
    'They run a zero-waste kitchen and show 20 projects.',
    'The company promises zero downtime and zero emissions.',
    'Its safety figures show zero accidents since 2015.',
    'The gauges read from 0 to 100 bar.',
    'They build loading bays and loading docks for warehouses.',
    'The brochure shows loading arms for tankers.',
    'They bake cookies for hotels in 10 countries.',
    'The team develops JavaScript applications.',
    'They have 20 years of experience and 1,000 customers.',
    'The website shows 100 projects, with figures from 2020.',
    'They store goods at 0 °C in 3 countries.',
    'They restore old photos.',
  ])
    assert.equal(reportsCapture(fine), false, fine);
});

test('email writers get only answers that still stand on the company website', async (t) => {
  const { db, lead, source, ask, drafted } = fixture(t);
  const id = source('website', website + '/', pageText);
  const list = source('list', 'internal:list', 'Visited the pump fair in 2025.');
  const answer = 'Harbour repairs centrifugal pumps.';
  const own = [{ source_id: id, quote: repair }];
  const used = () => [drafted().profile.includes(answer), firstEmailFacts(db, lead()).length > 0];
  await ask(answer, own);
  assert.deepEqual(used(), [true, true]);
  await ask(answer, [...own, { source_id: list, quote: 'Visited the pump fair in 2025.' }]);
  assert.deepEqual(used(), [false, false], 'part of it rests on a list');
  await ask(answer, own);
  // The page was read again. The sentence decides, not the number of the old copy.
  source('website', website + '/', pageText + ' New: a second workshop.');
  assert.deepEqual(used(), [true, true]);
  source('website', website + '/', 'We now sell only garden furniture.');
  assert.deepEqual(used(), [false, false]);
  const again = source('website', website + '/', pageText);
  await ask(answer, [{ source_id: again, quote: repair }]);
  assert.deepEqual(used(), [true, true]);
  // An answer saved before the guard existed.
  db.prepare("UPDATE dna_answers SET answer='The figures show zero. ' || answer").run();
  assert.deepEqual(used(), [false, false]);
  db.prepare('UPDATE dna_answers SET answer=?').run(answer);
  db.prepare("UPDATE dna_sources SET fetched_at='2026-01-01T00:00:00.000Z'").run();
  assert.deepEqual(used(), [false, false]);
  db.prepare('UPDATE dna_sources SET fetched_at=?').run(new Date().toISOString());
  db.prepare("UPDATE leads SET website='https://another.example' WHERE id=1").run();
  assert.deepEqual(used(), [false, false]);
  assert.equal(currentOwnPages(db, lead()).size, 0);
});
