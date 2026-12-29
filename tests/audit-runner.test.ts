import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import Database from 'better-sqlite3';
import { schemaGuard } from '../services/agy-bridge/input';
import { modelFor, ModelAccessError, parseAgyOutput } from '../services/agy-bridge/agy';
import { activeCompany, collectAudit, undoAudit, type Transport } from '../server/audit-company';
import { HttpError } from '../server/validation';
import { ShortWebsiteError, WebsiteHttpError } from '../server/network';
import {
  auditPrompt,
  combineReaders,
  readerSchema,
  readerText,
  verifyReader,
  type ReaderInput,
} from '../server/audit-reader';
import { createAuditRunner, configureAudit, auditProgress } from '../server/audit-runner';
import { installDataAuditSchema } from '../server/data-audit-schema';
import { repairBatchSql, repairKeySql } from '../server/audit-rechecks';
import { auditReadings, auditRepairNote, currentCheck } from '../server/company-check';
import { checkByPerson, recordCompanyCheck } from '../server/record-company-check';
import { upsertDnaSource } from '../server/dna-sources';
import { hash, now, type DB } from '../server/database';
import { saveProjectAi } from '../server/project-ai';
import {
  canDo,
  poolOf,
  readerBlocked,
  readerFailed,
  readerRecentlyOk,
  readerSucceeded,
  restAfter,
  worked,
} from '../server/worker-pool';
import { pauseAll, setWorkerControl, workerName } from '../server/worker-controls';
import { readerWait, refreshReaders } from '../server/audit-workers';
import { heldBack, noteWeekly, forgetWeekly, weeklyBlocked } from '../server/weekly-keep';
import { defaultKeepWeekly } from '../shared/weekly-keep';
import { fixture } from './unavailable-fixture';

const email = 'desk@workshop-tools.de';
const website = 'https://workshop-tools.de/';
const site = 'Example Workshop makes tools';
const country = 'Our headquarters are in France.';
const content =
  site + '. ' + country + ' We make precision tools for shipyards. Contact us at ' + email;
const html = '<p>' + content + '</p><script>private junk</script><p hidden>secret text</p>';
const good = (id: number) => ({
  id,
  site: { v: 'own', src: 1, quote: site },
  country: { v: 'yes', src: 1, quote: country, actual: '' },
  emails: { ok: [email], bad: [] as string[][] },
  dna: {},
  fix: { name: '', country: '', city: '' },
  why: '',
});
const correction = {
  wrong: 'Incorrect',
  answer: 'We make precision tools for shipyards.',
  found: true,
  evidence: [{ source_id: 1, quote: 'We make precision tools for shipyards.' }],
};
const before = {
  question_id: 1,
  question_key: 'offer',
  found: 1,
  answer: site,
  evidence: [{ source_id: 1, quote: site }],
};
const input: ReaderInput = {
  id: 1,
  name: 'Example Workshop',
  country: 'France',
  run: 1,
  record: 'RECORD 1',
  pages: [{ id: 1, url: website, title: 'Home', text: content }],
  emails: [{ email, source_url: website }],
  answers: [before],
};
const start = { running: true, at_once: 2 };

function newDna(db: DB, id: number) {
  return db
    .prepare(
      "INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at) VALUES(1,?,'[]','[]','agy','new','BDA',?)",
    )
    .run(id, now()).lastInsertRowid;
}

function manualCheck(db: DB, id: number) {
  const lead = activeCompany(db, 1, id)!;
  return checkByPerson(
    db,
    lead,
    { id: 1, role: 'admin', name: 'Manager' },
    {
      name: lead.name,
      website: lead.website,
      country: lead.country,
      revision: lead.revision,
      dna_run_id: lead.run,
      dna_confirmed: true,
      recipients: [email],
      note: 'Confirmed by hand',
      evidence: [
        { field: 'website', quote: site, url: lead.website },
        { field: 'country', quote: country, url: lead.website },
      ],
    },
  );
}

test('legacy answers that break the rules need a correction even if a reader approves', () => {
  for (const answer of ['A — B', 'Call [...]', 'Email ' + email, 'Call +33 123 456 789']) {
    const old = { ...input, answers: [{ ...before, answer }] };
    const keep = verifyReader(old, { ...good(1), dna: { offer: 'ok' } });
    const fix = verifyReader(old, { ...good(1), dna: { offer: correction } });
    const removed = combineReaders(old, keep, keep).answers[0];
    assert.equal(removed.found, 0, answer);
    assert.deepEqual(removed.evidence, []);
    assert.equal(combineReaders(old, keep, fix).answers[0].answer, correction.answer);
    assert.equal(combineReaders(old, fix, keep).answers[0].answer, correction.answer);
  }
});

test('strict form, every quoted source, hidden quotes, address coverage and two independent decisions', () => {
  assert.ok(schemaGuard(readerSchema(input)));
  assert.ok(
    schemaGuard(
      readerSchema({
        ...input,
        answers: Array.from({ length: 15 }, (_, i) => ({
          ...before,
          question_key: 'question_' + i,
        })),
      }),
    ),
  );
  assert.equal(modelFor('audit_opus'), 'claude-opus-5-5');
  assert.equal(modelFor('audit_sonnet'), 'claude-sonnet-5-5');
  assert.equal(modelFor('audit_gemini'), 'gemini-4-neon-high');
  for (const worker of ['agy', 'agy-2', 'codex', 'codex-2', 'claude-1'])
    assert.equal(canDo(worker, 'audit_gemini'), worker.startsWith('agy'));
  const line = { ...good(1), dna: { offer: 'ok' } };
  const verify = (raw: unknown) => verifyReader(input, raw);
  for (const invalid of [
    { ...line, extra: 1 },
    { ...line, site: { ...line.site, src: 2 } },
    { ...line, country: { ...line.country, quote: 'Not on this page at all' } },
    { ...line, emails: { ok: [], bad: [] } },
    { ...line, dna: {} },
    { ...line, dna: { offer: { ...correction, answer: 'The template text is visible.' } } },
    { ...line, dna: { offer: { ...correction, evidence: [{ source_id: 2, quote: site }] } } },
  ])
    assert.throws(() => verify(invalid));
  const hidden = {
    ...input,
    answers: [{ ...before, evidence: [{ source_id: 1, quote: 'A hidden business claim' }] }],
  };
  assert.match(readerText(hidden), /NOT SHOWN ON ANY PAGE/);
  assert.throws(() => verifyReader(hidden, line));
  const a = verify(line);
  const pair = (patch: object) => combineReaders(input, a, verify({ ...line, ...patch }));
  assert.equal(pair({}).reason, '');
  assert.equal(pair({}).answers[0].answer, site);
  assert.equal(pair({ dna: { offer: correction } }).answers[0].answer, correction.answer);
  assert.ok(pair({ site: { ...line.site, v: 'related' } }).reason);
  assert.ok(pair({ country: { ...line.country, v: 'unclear' } }).reason);
  assert.deepEqual(pair({ emails: { ok: [], bad: [[email, 'jobs']] } }).recipients, []);
});

function tradeNameAudit(name: string, host: string, quote: string, second = 'own', proof = quote) {
  const record = {
    ...input,
    name,
    answers: [],
    pages: [
      {
        ...input.pages[0],
        url: 'https://' + host + '/about',
        text: quote + ' ' + country,
        proofText: proof + ' ' + country,
      },
    ],
  };
  const read = (v: string, text: string) =>
    verifyReader(record, { ...good(1), site: { v, src: 1, quote: text } });
  // Only one reader quotes a name. The other cites a visible but uninformative sentence.
  return combineReaders(record, read('own', quote), read(second, country));
}

test('two own verdicts accept visible trade names and keep different names on hold', () => {
  for (const [name, host, quote] of [
    [
      'Atcom Technology & Communications',
      'atcom.ae',
      'For over two decades, ATCOM has been a leading provider...',
    ],
    ['DotComArabiaFZ-LLC', 'dotcomarabia.com', 'Dotcom Arabia Office 3003 Building A5 Dubai...'],
    ['Connec Me Education', 'connecme.com', 'ConnecME is an international educational company...'],
    ['Connec Me Education', 'connecme.com', 'Connec-Me is an educational company.'],
    ['C3 Automation (Branch)', 'example.org', 'C3 Automation is a trusted...'],
    [
      'Dms (member Of The Choueiri Group)',
      'example.org',
      'Digital Media Services (DMS) was founded in 2010 as the official digital media arm of Choueiri Group',
    ],
    ['Dms', 'example.org', 'Digital Media Services was founded in 2010.'],
    ['Boutiqaat.com', 'example.org', 'Copyright © 2026 Boutiqaat | by Boutiqaat IT'],
    ['Boutiqaat.com LLC, Dubai', 'example.org', 'Copyright © 2026 Boutiqaat | by Boutiqaat IT'],
    ['Blue-Water Establishment, Dubai', 'example.org', 'BlueWater makes tools.'],
    ['Blue Water PSC, UAE', 'example.org', 'Blue-Water makes tools.'],
    ['C3 Automation', 'shop.c3group.co.uk', 'C3 provides automation services.'],
  ]) {
    const result = tradeNameAudit(name, host, quote);
    assert.equal(result.reason, '', name);
    assert.deepEqual(
      result.readings.map((r) => r.proof.site),
      [true, false],
      name,
    );
    assert.equal(tradeNameAudit(name, host, quote, 'related').site, false, name);
  }
  for (const [name, host, quote] of [
    ['Ministry Of Finance, Uae', 'mof.gov.ae', 'وزارة المالية في دولة الإمارات'],
    ['Design Connexion (L.L.C)', 'designdubai.com', 'DesignDubai is an independent branding...'],
    [
      'COMPUTER & ELECTRONICS WORLD - L L C',
      'computerworld.ae',
      'Computerworld helps businesses...',
    ],
    ['Aten Communications LLC', 'aten.com', 'Aten Computer Communication Systems Trading LLC...'],
    ['Aten Communications LLC', 'aten.com', 'Aten computer systems is a supplier.'],
    ['Aten Communications LLC', 'aten.com', 'Aten Designs LLC is a supplier.'],
    ['Aten Communications LLC', 'aten.com', 'North Aten is a supplier.'],
    ['Atcom Technology', 'atcom.other.co.uk', 'ATCOM is a leading provider.'],
    ['Atcom Technology', 'myatcom.com', 'ATCOM is a leading provider.'],
    ['Atcom Technology', 'atcom.ae', 'Our partners include ATCOM and others.'],
    ['Atcom Technology', 'atcom.ae', 'Contact info@atcom.ae or visit atcom.ae.'],
    ['Atcom Technology', 'atcom.ae', 'DATCOM is a leading provider.'],
    [
      'Dms (member of Example)',
      'example.org',
      'Different Business Services (DMS) was founded here.',
    ],
    ['Dms', 'example.org', 'Developing marketing solutions is our job.'],
    ['Blue Water Dubai', 'example.org', 'Blue Water makes tools.'],
  ])
    assert.match(tradeNameAudit(name, host, quote).reason, /belongs/, name);
});

test('a short name needs a distinctive word and the original visible page', () => {
  for (const word of [
    'Global',
    'General',
    'Trading',
    'International',
    'Al',
    'The',
    'United',
    'Gulf',
    'Emirates',
    'Dubai',
    'Group',
    'Company',
    'Technology',
    'Services',
    'Solutions',
    'ABC',
    '1234',
  ]) {
    assert.equal(
      tradeNameAudit(word + ' Tools', word + '.ae', word + ' is a manufacturer.').site,
      false,
      word,
    );
  }
  const quote = 'ATCOM is a leading provider.';
  for (const page of [
    'Our business is growing.',
    'DATCOM is a leading provider. ATCOM Computer sells tools.',
  ])
    assert.equal(tradeNameAudit('Atcom Technology', 'atcom.ae', quote, 'own', page).site, false);
});

test('only cosmetic fixes are ignored and they never substitute for site or country proof', () => {
  const record = {
    ...input,
    name: 'The A & B Works',
    country: 'United Arab Emirates',
    answers: [],
    pages: [{ ...input.pages[0], text: 'The A & B Works makes tools. Our office is in Dubai.' }],
  };
  const line = {
    ...good(1),
    site: { v: 'own', src: 1, quote: 'The A & B Works makes tools' },
    country: { v: 'yes', src: 1, quote: 'Our office is in Dubai.', actual: '' },
  };
  const first = verifyReader(record, line);
  const reason = (name: string, country = 'uae') =>
    combineReaders(
      record,
      first,
      verifyReader(record, { ...line, fix: { name, country, city: '' } }),
    ).reason;
  for (const suffix of [
    'LLC',
    'L.L.C',
    'LLC.',
    'FZE',
    'FZ-LLC',
    'FZCO',
    'WLL',
    'W.L.L.',
    'Est.',
    'Establishment',
    'Co.',
    'Company',
    'Ltd',
    'Limited',
    'PJSC',
    'PSC',
    'Group',
    'Trading',
    'Trading Co. LLC',
  ]) {
    assert.equal(reason('a AND b-works, ' + suffix), '', suffix);
  }
  for (const name of [
    'A and C Works',
    'A & B Works East',
    'A & B Trading Works',
    'Group A & B Works',
  ])
    assert.match(reason(name), /name and country/);
  assert.match(reason('', 'Oman'), /name and country/);
  assert.match(reason('', 'UAE and Oman'), /name and country/);
  const saudi = {
    ...record,
    country: 'KSA',
    pages: [{ ...record.pages[0], text: 'The A & B Works makes tools. Our office is in Riyadh.' }],
  };
  const r = verifyReader(saudi, {
    ...line,
    country: { ...line.country, quote: 'Our office is in Riyadh.' },
    fix: { name: '', country: 'saudi arabia', city: '' },
  });
  assert.equal(combineReaders(saudi, r, r).reason, '');
});

test('bounded fill follows the five bands and skips archived and current readings, including BDA holds', async (t) => {
  const f = fixture(t);
  const { db } = f;
  const add = async (country: string, score: number, web = true) => {
    const id = await f.lead({ country, name: 'Sample ' + country + ' ' + score });
    db.prepare('UPDATE leads SET score=?,website=? WHERE project_id=1 AND id=?').run(
      score,
      web ? website : '',
      id,
    );
    return id;
  };
  const last = await add('France', 6),
    other = await add('France', 70),
    none = await add('Qatar', 6, false),
    low = await add('Oman', 68),
    first = await add('KSA', 80);
  const archived = await add('UAE', 99);
  db.prepare('UPDATE leads SET archived_at=? WHERE project_id=1 AND id=?').run(now(), archived);
  await f.lead({ country: 'UAE' }, 2);
  db.prepare('UPDATE projects SET archived_at=? WHERE id=2').run(now());
  const held = await add('Kuwait', 90),
    voided = await add('Bahrain', 73);
  for (const id of [held, voided])
    recordCompanyCheck(db, {
      project_id: 1,
      lead_id: id,
      method: 'reader',
      result: 'unclear',
      reason: 'Check manually.',
    });
  db.prepare('UPDATE company_checks SET voided_at=? WHERE project_id=1 AND lead_id=?').run(
    now(),
    voided,
  );
  configureAudit(db, start);
  await createAuditRunner(db, f.secrets).runNext();
  assert.deepEqual(
    db.prepare('SELECT lead_id FROM audit_queue ORDER BY priority,lead_id').pluck().all(),
    [voided, first, low, none, other, last],
  );
  const progress = auditProgress(db);
  assert.deepEqual(
    progress.stages.map((s) => s.total),
    [1, 1, 1, 1, 1],
  );
  assert.deepEqual(progress.rechecks, { done: 0, pending: 1 });
  assert.equal(progress.total, 6);
  assert.equal(progress.done, 0);
  assert.equal(progress.companies_per_hour, null);
  const plan = (sql: string, id: number) =>
    JSON.stringify(db.prepare('EXPLAIN QUERY PLAN ' + sql).all(1, id));
  assert.match(plan(repairBatchSql, 0), /SEARCH company_checks USING INDEX audit_repair/);
  const repairPlan = plan(repairKeySql, voided);
  assert.doesNotMatch(repairPlan, /SCAN (leads|l)\b/);
  assert.match(repairPlan, /SEARCH l USING INTEGER PRIMARY KEY/);
  assert.match(repairPlan, /company_checks_latest/);
  assert.match(repairPlan, /dna_runs_lead/);
  assert.match(repairPlan, /lead_field_history_lead/);
  assert.match(
    JSON.stringify(
      db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT lead_id FROM audit_queue INDEXED BY audit_project_next WHERE project_id=1 AND state='queued' ORDER BY priority,lead_id LIMIT 1",
        )
        .all(),
    ),
    /audit_project_next/,
  );
});

test('restart waits for lease expiry, recovers interrupted work and sends missing websites directly to repair', async (t) => {
  const f = fixture(t);
  const id = await f.lead({ country: 'Oman' });
  configureAudit(f.db, start);
  await createAuditRunner(f.db, f.secrets).runNext();
  f.db.exec("UPDATE audit_queue SET state='working',attempts=1");
  const { db, secrets, app } = f.restart();
  const b = createAuditRunner(db, secrets);
  await b.runNext();
  assert.equal(auditProgress(db).working, 1);
  db.exec('UPDATE audit_control SET expires=0');
  await b.runNext();
  assert.equal(auditProgress(db).held, 1);
  assert.equal(auditProgress(db).today, 1);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 2);
  const lead = activeCompany(db, 1, id)!;
  assert.equal(lead.check_id, null);
  assert.match(auditRepairNote(db, lead)!, /website/);
  const get = async (url: string) =>
    (
      await request(app)
        .get('/api/projects/1/leads' + url)
        .set('Cookie', 'innovista_session=' + '1'.repeat(64))
        .expect(200)
    ).body;
  assert.match((await get('/' + id)).company_check.reason, /website/);
  const repairs = async () => {
    const data = await get('?company_checked=repair');
    return data.leads ?? data;
  };
  assert.equal((await repairs()).length, 1);
  undoAudit(db, 1, id, lead.check_id!);
  assert.equal((await repairs()).length, 0);
  assert.equal(auditProgress(db).held, 0);
  assert.equal(db.prepare('SELECT count(*) FROM ai_usage_events').pluck().get(), 0);
});

async function setup(t: TestContext, transport: Transport = {}) {
  const f = fixture(t);
  const { db, secrets } = f;
  const state = {
    active: 0,
    peak: 0,
    reads: 0,
    ops: [] as string[],
    leases: [] as { bulk: boolean; op: string }[],
    prompts: [] as string[],
    systems: [] as string[],
    adjust: (_line: ReturnType<typeof good>, _op: string) => {},
    slots: 4,
    occupied: 0,
    invalid: false,
    move: false,
    dna: false,
    capable: true,
    refuse: false,
    five: 1,
    week: 1,
    claudeWeek: 1,
    gemini: true,
    geminiModel: 'gemini-4-neon-high',
    renews: new Date(Date.now() + 5 * 86400000).toISOString(),
    claude: false,
    edit: false,
    touch: false,
    failure: '',
    afterFirst: () => {},
    slow: 0,
    gate: Promise.resolve(),
    keep: false,
    unclear: false,
  };
  const server = createServer(async (req, res) => {
    const send = (body: object, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const bucket = (remaining: number) => ({
      remaining,
      resetsAt: new Date(Date.now() + 86400000 * 5).toISOString(),
    });
    if (req.url === '/health')
      return send({
        auth: 'signed_in',
        healthy: true,
        auditReaders: state.capable,
        slots: state.slots,
        active: state.occupied,
        usageByOp: state.claude
          ? undefined
          : {
              audit_sonnet: {
                weekly: {
                  used: 100 - state.claudeWeek * 100,
                  resetsAt: state.renews,
                  observedAt: now(),
                },
              },
              audit_gemini: state.gemini
                ? {
                    weekly: {
                      used: 100 - state.week * 100,
                      resetsAt: state.renews,
                      observedAt: now(),
                    },
                    fiveHour: {
                      used: 100 - state.five * 100,
                      resetsAt: state.renews,
                      observedAt: now(),
                    },
                  }
                : undefined,
            },
        quota: { observedAt: now(), weekly: bucket(state.week), fiveHour: bucket(state.five) },
      });
    let body = '';
    for await (const chunk of req) body += chunk;
    const job = JSON.parse(body);
    if (req.url === '/imt/lease') {
      state.leases.push(job);
      if (state.refuse) {
        const quota =
          state.failure === 'limit'
            ? undefined
            : {
                observedAt: now(),
                weekly: { remaining: 0, resetsAt: state.renews },
              };
        return send({ error: 'quota_exhausted', quota }, 429);
      }
      return send({ lease: 'e'.repeat(64) });
    }
    state.ops.push(job.op);
    if (state.edit) db.exec('UPDATE leads SET revision=revision+1 WHERE project_id=1');
    if (state.touch) db.exec("UPDATE leads SET updated_at='2025-01-01' WHERE project_id=1");
    if (state.failure === 'lost') return res.destroy();
    if (state.failure === 'worker' || state.failure === 'access')
      return send({ error: 'agy_failed', modelUnavailable: state.failure === 'access' }, 502);
    if (state.failure === 'agy_failed' || state.failure === 'timeout')
      return send({ error: state.failure }, 502);
    if (state.failure === 'malformed') return send({ data: 'invalid' });
    state.peak = Math.max(++state.active, state.peak);
    const text = job.input.parts[0].text;
    state.prompts.push(text);
    state.systems.push(job.system);
    const id = Number(/RECORD (\d+)/.exec(text)?.[1]);
    const line = good(id);
    if (state.invalid) line.site.quote = 'Invented text that is absent';
    state.adjust(line, job.op);
    if (state.dna)
      line.dna = { offer: state.keep || job.op === 'audit_sonnet' ? 'ok' : correction };
    if (state.unclear) line.country.v = 'unclear';
    if (id === state.slow) await state.gate;
    await delay(15);
    state.active--;
    if (job.op === 'audit_sonnet') state.afterFirst();
    send({
      model:
        state.failure === 'unexpected'
          ? 'claude-haiku'
          : state.claude
            ? job.op.slice(6)
            : job.op === 'audit_gemini'
              ? state.geminiModel
              : modelFor(job.op)!,
      data: line,
      usage: { input: 50, output: 10, thinking: 0, cache_read: 0 },
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const uid = db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get() as string;
  const env = {
    IMT_AGY_PROJECTS: uid,
    IMT_INHOUSE_PROJECTS: uid,
    AGY_BRIDGE_URL: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    INNOVISTA_DATA_DIR: dirname(db.name),
  };
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    server.close();
    server.closeAllConnections();
    for (const k of Object.keys(env))
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
  });
  saveProjectAi(
    db,
    secrets,
    1,
    { source: 'agy', revision: 0, agy_reserve_weekly: 0.3, agy_reserve_5h: 0.18 },
    { id: 1, name: 'Manager', role: 'admin' },
  );
  const add = (n = 0) =>
    f.lead({
      name: n ? 'Workshop ' + n : 'Example Workshop',
      country: 'France',
      website: n ? 'https://workshop-tools' + n + '.de/' : website,
      notes: 'confidential note',
    });
  const runner = createAuditRunner(db, secrets, {
    fetchText: async () => '',
    fetchWebsite: async (url) => {
      state.reads++;
      if (state.failure === 'website') throw Error('timeout');
      if (state.failure === 'blocked') throw new WebsiteHttpError(403);
      return {
        url: state.move ? 'https://alternative-tools.de/' : url,
        content,
        html,
        links: [],
        truncated: false,
      };
    },
    ...transport,
  });
  return {
    ...f,
    runner,
    state,
    add,
    async begin(at_once = 2) {
      configureAudit(db, { running: true, at_once });
      await runner.runNext();
    },
  };
}

test('a 403 recovered in a browser uses the crawl plan, saved sources and both blind readers', async (t) => {
  const { db, add, state, begin, runner } = await setup(t, {
    fetchText: async () => 'User-agent: *\nDisallow: /about',
  });
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('dna_page_limit','2')").run();
  state.failure = 'blocked';
  const id = await add();
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  process.env.IMT_PAGE_READER_URL = 'http://imt-page-reader:8793';
  process.env.IMT_PAGE_READER_TOKEN = 'r'.repeat(32);
  t.after(() => {
    delete process.env.IMT_PAGE_READER_URL;
    delete process.env.IMT_PAGE_READER_TOKEN;
  });
  t.mock.method(globalThis, 'fetch', async (target: URL, init?: RequestInit) => {
    if (String(target) !== 'http://imt-page-reader:8793/read') return originalFetch(target, init);
    const { url } = JSON.parse(String(init?.body));
    calls.push(url);
    const links =
      '<a href="/about">About</a><a href="/contact">Contact</a><a href="/services">Services</a>';
    return Response.json({
      finalUrl: url,
      status: 200,
      contentType: 'text/html',
      title: 'Workshop',
      html: url === website ? html + links : '<p>Repair and maintenance services</p>' + html,
    });
  });
  await begin();
  await runner.runNext();
  assert.equal(state.reads, 1);
  assert.deepEqual(calls, [website, website + 'services']);
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_gemini']);
  assert.equal(state.prompts[0], state.prompts[1]);
  assert.match(state.prompts[0], /Repair and maintenance/);
  assert.doesNotMatch(state.prompts[0], /private junk|secret text|confidential note/);
  assert.equal(currentCheck(db, activeCompany(db, 1, id)!).checked, true);
  assert.equal(
    db
      .prepare(
        `SELECT count(*) FROM dna_sources WHERE project_id=1 AND lead_id=?
    AND kind='website' AND title LIKE '%read in a browser%' AND text NOT LIKE '%read in a browser%'`,
      )
      .pluck()
      .get(id),
    2,
  );
});

test('website diagnostics classify known failures without logging remote content or secrets', async (t) => {
  const { db, runner, begin, add, state } = await setup(t, {
    fetchWebsite: async () => {
      throw new TypeError('fetch failed: private page text ' + email + ' token=secret');
    },
  });
  const id = await add();
  const lead = activeCompany(db, 1, id)!;
  const logs: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => logs.push(args));
  const coded = (code: string) => Object.assign(new Error('private page text ' + email), { code });
  for (const [error, reason] of [
    [coded('ECONNRESET'), /reset the connection/],
    [coded('EPROTO'), /secure connection/],
    [coded('ERR_TLS_CERT_ALTNAME_INVALID'), /HTTPS/],
    [coded('HPE_INVALID_HEADER_TOKEN'), /invalid HTTP/],
    [coded('ERR_INVALID_URL'), /address is invalid/],
    [
      new HttpError(400, 'Only public HTTP(S) websites on standard ports are supported.'),
      /address is invalid/,
    ],
    [
      new HttpError(502, 'Remote redirect refused. Use the final public URL.'),
      /redirects too many/,
    ],
    [new HttpError(413, 'The remote response is too large.'), /too large/],
    [new HttpError(422, 'This URL does not serve a readable web page.'), /unsupported file type/],
  ] as const) {
    await assert.rejects(
      collectAudit(db, lead, {
        fetchText: async () => '',
        fetchWebsite: async () => {
          throw error;
        },
      }),
      reason,
    );
  }
  await begin();
  for (let i = 0; i < 3; i++) await runner.runNext();
  assert.equal(
    auditRepairNote(db, lead),
    'The website could not be read. Check the address and access permissions.',
  );
  assert.deepEqual(state.ops, []);
  assert.match(JSON.stringify(logs.at(-1)), /TypeError/);
  assert.match(JSON.stringify(logs.at(-1)), /fetch failed/);
  assert.match(JSON.stringify(logs), /HPE_INVALID_HEADER_TOKEN/);
  assert.match(JSON.stringify(logs.at(-1)), new RegExp('"lead":' + id));
  assert.doesNotMatch(JSON.stringify(logs), /private|desk@|secret|token=/);
});

test('missing website goes to BDA, 403 fails once, and missing redirect hosts do not condemn the saved address', async (t) => {
  const { db, runner, add, begin, state } = await setup(t, {
    fetchText: undefined,
    robotsRequest: async (url) => {
      if (new URL(url).hostname === 'workshop-tools.de')
        throw Object.assign(Error('private'), { code: 'ENOTFOUND', hostname: 'workshop-tools.de' });
      return { status: 200, text: '' };
    },
    fetchWebsite: async (url) => {
      if (url.includes('tools1')) throw new WebsiteHttpError(403);
      throw Object.assign(Error('private'), { code: 'ENOTFOUND', hostname: 'cdn.example.org' });
    },
  });
  const missing = await add();
  const blocked = await add(1);
  const away = await add(2);
  await begin();
  for (let i = 0; i < 5; i++) await runner.runNext();
  const row = db.prepare(
    'SELECT state,attempts,last_error FROM audit_queue WHERE project_id=1 AND lead_id=?',
  );
  const reason = "The website address does not exist any more. Find the company's current website.";
  assert.deepEqual(row.get(missing), { state: 'held', attempts: 1, last_error: reason });
  assert.equal(auditRepairNote(db, activeCompany(db, 1, missing)!), reason);
  assert.deepEqual(row.get(blocked), {
    state: 'failed',
    attempts: 1,
    last_error: 'The website blocks automated reading. Check it in a browser.',
  });
  assert.equal((row.get(away) as { state: string }).state, 'failed');
  assert.deepEqual(state.ops, []);
  for (const table of ['company_checks', 'dna_runs', 'dna_sources'])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + table)
        .pluck()
        .get(),
      0,
    );
});

test('expired certificates on robots fail once without a check or DNA run', async (t) => {
  const { db, runner, add, begin, state } = await setup(t, {
    fetchText: undefined,
    robotsRequest: async () => {
      throw Object.assign(Error('private'), { code: 'CERT_HAS_EXPIRED' });
    },
  });
  await add();
  await begin();
  await runner.runNext();
  assert.deepEqual(db.prepare('SELECT state,attempts,last_error FROM audit_queue').get(), {
    state: 'failed',
    attempts: 1,
    last_error: "The website's security certificate has expired. Check it in a browser.",
  });
  assert.equal(state.reads, 0);
  assert.deepEqual(state.ops, []);
  for (const table of ['company_checks', 'dna_runs', 'dna_sources'])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + table)
        .pluck()
        .get(),
      0,
    );
});

for (const cause of ['timeout', '429', '503', 'robots'] as const) {
  test(
    'audit defers ' + cause + ' without blocking the next company and stops after three attempts',
    async (t) => {
      let calls = 0;
      const { db, runner, add, begin, state } = await setup(t, {
        fetchText: undefined,
        robotsRequest: async (url) => {
          if (cause === 'robots' && url.includes('tools.de')) {
            calls++;
            return { status: 503, text: '' };
          }
          return { status: 404, text: '' };
        },
        fetchWebsite: async (url) => {
          if (url.includes('tools1')) throw new WebsiteHttpError(403);
          calls++;
          if (cause === 'timeout') throw Object.assign(Error(), { code: 'ETIMEDOUT' });
          throw new WebsiteHttpError(Number(cause));
        },
      });
      const id = await add();
      await add(1);
      newDna(db, id);
      const read = () =>
        db
          .prepare(
            'SELECT state,attempts,retry_at,retry_until,updated_at,done_day FROM audit_queue WHERE project_id=1 AND lead_id=?',
          )
          .get(id) as {
          state: string;
          attempts: number;
          retry_at: number;
          retry_until: number;
          updated_at: number;
          done_day: string | null;
        };
      await begin(1);
      await runner.runNext();
      const end = read().retry_until;
      assert.ok(end > Date.now() + 23 * 3600000 && end <= Date.now() + 24 * 3600000);
      for (const [index, hours] of [2, 18].entries()) {
        const row = read();
        assert.equal(row.state, 'queued');
        assert.equal(row.attempts, index + 1);
        assert.equal(row.done_day, null);
        assert.equal(row.retry_until, end);
        assert.ok(Math.abs(row.retry_at - row.updated_at - hours * 3600000) < 1000);
        await runner.runNext();
        assert.equal(auditProgress(db).failed, 1);
        assert.equal(calls, index + 1);
        db.prepare('UPDATE audit_queue SET retry_at=1 WHERE project_id=1 AND lead_id=?').run(id);
        await runner.runNext();
      }
      assert.equal(read().state, 'failed');
      assert.equal(read().attempts, 3);
      assert.equal(calls, 3);
      assert.deepEqual(state.ops, []);
      assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
      assert.equal(db.prepare('SELECT count(*) FROM dna_runs').pluck().get(), 1);
    },
  );
}

test('a successful retry writes one check and reuses unchanged DNA', async (t) => {
  const { db, runner, add, begin, state } = await setup(t);
  const id = await add();
  const run = newDna(db, id);
  state.failure = 'website';
  await begin();
  await runner.runNext();
  assert.equal(state.reads, 1);
  assert.equal(activeCompany(db, 1, id)!.check_id, null);
  state.failure = '';
  db.prepare('UPDATE audit_queue SET retry_at=1 WHERE project_id=1 AND lead_id=?').run(id);
  await runner.runNext();
  await runner.runNext();
  assert.equal(state.reads, 2);
  assert.equal(auditProgress(db).checked, 1);
  assert.equal(activeCompany(db, 1, id)!.run, run);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 1);
});

test('a paused audit never starts another website attempt after the retry window', async (t) => {
  const { db, runner, add, begin, state } = await setup(t);
  await add();
  state.failure = 'website';
  await begin();
  await runner.runNext();
  configureAudit(db, { ...start, running: false });
  db.exec('UPDATE audit_queue SET retry_at=1, retry_until=2');
  configureAudit(db, start);
  await runner.runNext();
  assert.equal(state.reads, 1);
  assert.equal(auditProgress(db).failed, 1);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
});

test('1010279: retiring proof voids Checked and wakes the idle runner only once', async (t) => {
  const { db, runner, state, add, begin } = await setup(t);
  const id = await add();
  const lead = { project_id: 1, id };
  await begin();
  await runner.runNext();
  await runner.runNext();
  assert.equal(auditProgress(db).position, 'Watching for repairs');
  const original = currentCheck(db, lead);
  assert.equal(original.checked, true);
  db.prepare(
    'UPDATE dna_sources SET superseded_at=? WHERE project_id=1 AND lead_id=? AND id=?',
  ).run(now(), id, original.evidence[0].source_id);
  assert.equal(currentCheck(db, lead).reason, 'Check the website evidence again.');
  newDna(db, id);
  await runner.runNext();
  assert.equal(currentCheck(db, lead).checked, true);
  assert.deepEqual(auditProgress(db).rechecks, { done: 1, pending: 0 });
  assert.equal(auditProgress(db).total, 1);
  await runner.runNext();
  assert.equal(state.ops.length, 4);
  assert.equal(
    db
      .prepare('SELECT count(*) FROM company_checks WHERE project_id=1 AND lead_id=?')
      .pluck()
      .get(id),
    2,
  );
});

test('1001111: four DNA runs after unclear coalesce on fill, then only new repairs wake it', async (t) => {
  const { db, runner, state, add, begin } = await setup(t);
  const id = await add();
  state.unclear = true;
  await begin();
  await runner.runNext();
  configureAudit(db, { ...start, running: false });
  db.prepare(
    "UPDATE company_checks SET checked_at='2026-01-01T00:00:00Z',reason='Website may belong to another company' WHERE project_id=1 AND lead_id=?",
  ).run(id);
  for (let i = 0; i < 4; i++) newDna(db, id);
  // Simulate an upgrade: the old queue is already past this company, with no notifications.
  db.exec('DELETE FROM audit_changes');
  configureAudit(db, start);
  await runner.runNext();
  assert.equal(auditProgress(db).held, 1);
  assert.deepEqual(auditProgress(db).rechecks, { done: 1, pending: 0 });
  db.prepare('UPDATE leads SET updated_at=? WHERE project_id=1 AND id=?').run(now(), id);
  await runner.runNext();
  assert.equal(state.ops.length, 4);
  newDna(db, id);
  await runner.runNext();
  await runner.runNext();
  assert.equal(state.ops.length, 6);
  await delay(5);
  db.prepare(
    `INSERT INTO lead_field_history(project_id,lead_id,field,previous_value,new_value,origin,changed_by,changed_at)
    VALUES(1,?,'city','Old','New','person','BDA',?)`,
  ).run(id, now());
  await runner.runNext();
  assert.equal(state.ops.length, 8);
  state.unclear = false;
  db.prepare('UPDATE leads SET website=? WHERE project_id=1 AND id=?').run(website + 'about', id);
  await runner.runNext();
  await runner.runNext();
  assert.equal(state.ops.length, 10);
  assert.equal(currentCheck(db, { project_id: 1, id }).checked, true);
});

test('a current person check wins at fill and after a re-check is queued', async (t) => {
  const { db, runner, state, add, begin } = await setup(t);
  const first = await add();
  const second = await add(2);
  for (const id of [first, second]) {
    recordCompanyCheck(db, { project_id: 1, lead_id: id, method: 'reader', result: 'failed' });
    newDna(db, id);
  }
  assert.equal(manualCheck(db, first).checked, true);
  await begin();
  assert.deepEqual(auditProgress(db).rechecks, { done: 0, pending: 1 });
  assert.equal(manualCheck(db, second).checked, true);
  await runner.runNext();
  await runner.runNext();
  assert.equal(state.reads, 0);
  assert.equal(auditProgress(db).total, 0);
});

test('a failed re-check stays exhausted across restart until another DNA run', async (t) => {
  const { db, runner, state, add, begin } = await setup(t);
  const id = await add();
  recordCompanyCheck(db, { project_id: 1, lead_id: id, method: 'reader', result: 'unclear' });
  newDna(db, id);
  state.failure = 'blocked';
  await begin();
  for (let i = 0; i < 4; i++) await runner.runNext();
  assert.equal(auditProgress(db).failed, 1);
  configureAudit(db, { ...start, running: false });
  state.failure = '';
  configureAudit(db, start);
  await runner.runNext();
  assert.equal(state.reads, 1);
  assert.equal(
    db
      .prepare('SELECT count(*) FROM company_checks WHERE project_id=1 AND lead_id=?')
      .pluck()
      .get(id),
    1,
  );
  configureAudit(db, { ...start, running: false });
  newDna(db, id);
  await runner.runNext();
  assert.equal(state.reads, 1);
  configureAudit(db, start);
  await runner.runNext();
  assert.equal(state.reads, 2);
  assert.equal(auditProgress(db).checked, 1);
});

test('real bulk leases, blind prompts, append DNA, gate, undo and unchanged stage and mail', async (t) => {
  const { db, state, add, runner, begin } = await setup(t);
  const id = await add();
  state.dna = true;
  const run = db
    .prepare(
      "INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at) VALUES(1,?,'[]','[]','agy','old','Tester',?)",
    )
    .run(id, now()).lastInsertRowid;
  db.prepare(
    "INSERT INTO dna_answers(run_id,question_id,question_key,found,answer,evidence_json) VALUES(?,1,'offer',1,?,?)",
  ).run(run, site, JSON.stringify(before.evidence));
  const stages = () =>
    db.prepare('SELECT * FROM lead_status_events WHERE project_id=1 AND lead_id=?').all(id);
  const initial = stages();
  await begin();
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_gemini']);
  assert.ok(state.leases.every((l) => l.bulk));
  assert.equal(state.prompts[0], state.prompts[1]);
  assert.doesNotMatch(state.prompts[0], /private junk|secret text|confidential note/);
  const lead = activeCompany(db, 1, id)!;
  assert.equal(currentCheck(db, lead).checked, true, JSON.stringify(auditProgress(db)));
  assert.equal(auditProgress(db).checked, 1);
  assert.equal(
    db.prepare("SELECT count(*) FROM ai_usage_events WHERE funding='agy'").pluck().get(),
    2,
  );
  const latest = () =>
    db
      .prepare(
        'SELECT answer FROM dna_answers a JOIN dna_runs r ON r.id=a.run_id WHERE r.project_id=1 AND r.lead_id=? ORDER BY r.id DESC LIMIT 1',
      )
      .pluck()
      .get(id);
  assert.equal(latest(), correction.answer);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM audit_events WHERE project_id=1 AND action='lead.dna_checked' AND actor='Data audit'",
      )
      .pluck()
      .get(),
    1,
  );
  undoAudit(db, 1, id, lead.check_id!);
  assert.equal(latest(), site);
  assert.equal(currentCheck(db, lead).checked, false);
  assert.throws(() => undoAudit(db, 1, id, lead.check_id!));
  assert.deepEqual(stages(), initial);
  for (const table of [
    'email_messages',
    'email_deliveries',
    'email_drafts',
    'scheduled_emails',
    'bulk_import_runs',
  ])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + table)
        .pluck()
        .get(),
      0,
    );
});

for (const failure of ['worker', 'agy_failed', 'malformed', 'timeout', 'lost', 'limit']) {
  test(failure + ' requeues the company, cools only that model and recovers', async (t) => {
    const { db, state, runner, add, begin } = await setup(t);
    const id = await add();
    manualCheck(db, id);
    db.prepare('UPDATE company_checks SET voided_at=? WHERE project_id=1 AND lead_id=?').run(
      now(),
      id,
    );
    const lead = activeCompany(db, 1, id)!;
    const original = currentCheck(db, lead);
    await begin(1);
    db.exec('UPDATE audit_queue SET attempts=2');
    state.failure = failure;
    state.refuse = failure === 'limit';
    await runner.runNext();
    assert.deepEqual(
      db.prepare('SELECT state,attempts,last_error,done_day FROM audit_queue').get(),
      { state: 'queued', attempts: 2, last_error: '', done_day: null },
    );
    assert.equal(state.leases.length, 1);
    assert.equal(auditProgress(db).failed, 0);
    assert.equal(auditProgress(db).last_error, '');
    assert.equal(auditRepairNote(db, lead), undefined);
    assert.deepEqual(currentCheck(db, lead), original);
    assert.equal(db.prepare('SELECT count(*) FROM dna_sources').pluck().get(), 0);
    assert.equal(poolOf(db).rest.size, 0);
    assert.ok(readerBlocked(db, 'agy', 'sonnet', Date.now()));
    assert.equal(readerBlocked(db, 'agy', 'opus', Date.now()), undefined);
    assert.equal(readerBlocked(db, 'agy-2', 'sonnet', Date.now()), undefined);
    state.failure = '';
    state.refuse = false;
    await codexReader(t, db);
    poolOf(db).looks.clear();
    await runner.runNext();
    assert.equal(state.ops.at(-1), 'audit_opus');
    assert.equal(auditProgress(db).checked, 1);
  });
}

test('a Gemini timeout drops the partial pair and leaves Sonnet available with Codex', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  await add();
  await begin(1);
  state.afterFirst = () => {
    state.failure = 'timeout';
  };
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_gemini']);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM audit_readings').pluck().get(), 0);
  assert.ok(readerBlocked(db, 'agy', 'gemini', Date.now()));
  assert.equal(readerBlocked(db, 'agy', 'sonnet', Date.now()), undefined);
  state.afterFirst = () => {};
  state.failure = '';
  const codex = await codexReader(t, db);
  poolOf(db).looks.clear();
  await runner.runNext();
  assert.equal(codex.calls.length, 1);
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_gemini', 'audit_sonnet']);
  assert.equal(auditProgress(db).checked, 1);
});

test('a new weekly refusal shows the Claude reset before the next poll', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  state.claudeWeek = 1;
  state.refuse = true;
  await add();
  await begin(1);
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /agy — Claude weekly limit \(renews /);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.equal(state.ops.length, 0);
});

test('a weekly limit between readers frees the slot for website work', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-28T12:00:00Z') });
  state.claudeWeek = 1;
  state.renews = '2027-01-03T00:00:00Z';
  state.afterFirst = () => {
    t.mock.timers.tick(1000);
    state.week = 0;
    poolOf(db).looks.clear();
  };
  const first = await add();
  await add(1);
  await begin(1);
  await runner.runNext();
  assert.ok(auditProgress(db).waiting.includes('agy — Gemini weekly limit (renews 3 Jan)'));
  assert.equal(auditProgress(db).working, 0);
  assert.deepEqual(state.ops, ['audit_sonnet']);
  assert.equal(db.prepare('SELECT sum(attempts) FROM audit_queue').pluck().get(), 0);
  state.failure = 'blocked';
  await runner.runNext();
  assert.equal(auditProgress(db).queued, 1);
  assert.equal(auditProgress(db).failed, 1);
  db.prepare("UPDATE leads SET website='' WHERE project_id=1 AND id=?").run(first);
  await runner.runNext();
  assert.equal(auditProgress(db).queued, 0);
  assert.deepEqual(state.ops, ['audit_sonnet']);
});

test('backoff doubles to two hours, then requires usage newer than the fifth failure', async (t) => {
  const { db, state } = await setup(t);
  state.claudeWeek = 1;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await refreshReaders(db);
  const blocked = () => readerBlocked(db, 'agy', 'sonnet', Date.now());
  const fail = () => readerFailed(db, 'agy', 'sonnet', 'engine failed');
  for (const minutes of [10, 20, 40, 80, 120]) {
    fail();
    t.mock.timers.tick(minutes * 60_000 - 1);
    assert.match(blocked()!, /cooling down/);
    t.mock.timers.tick(1);
    if (minutes < 120) assert.equal(blocked(), undefined);
  }
  assert.match(blocked()!, /fresh usage/);
  state.claudeWeek = 0;
  await refreshReaders(db);
  assert.match(blocked()!, /fresh usage/);
  state.claudeWeek = 1;
  state.week = 0;
  t.mock.timers.tick(60_000);
  await refreshReaders(db);
  assert.equal(blocked(), undefined);
  assert.match(fail(), /120 min/);
  readerSucceeded(db, 'agy', 'sonnet');
  assert.match(fail(), /10 min/);
});

test('failures inside one cooldown count once, so a burst does not jump to two hours', async (t) => {
  const { db, state } = await setup(t);
  state.claudeWeek = 1;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await refreshReaders(db);
  const blocked = () => readerBlocked(db, 'agy', 'sonnet', Date.now());
  for (let i = 0; i < 7; i++) readerFailed(db, 'agy', 'sonnet', 'timed out');
  t.mock.timers.tick(10 * 60_000);
  assert.equal(blocked(), undefined);
  assert.match(readerFailed(db, 'agy', 'sonnet', 'timed out'), /20 min/);
});

test('a reader that answered in the last five minutes counts as recently ok', async (t) => {
  const { db } = await setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  assert.equal(readerRecentlyOk(db, 'agy', 'sonnet'), false);
  readerSucceeded(db, 'agy', 'sonnet');
  t.mock.timers.tick(4 * 60_000);
  assert.equal(readerRecentlyOk(db, 'agy', 'sonnet'), true);
  t.mock.timers.tick(2 * 60_000);
  assert.equal(readerRecentlyOk(db, 'agy', 'sonnet'), false);
});

test('a readable site cannot block website-only results or expire a past website retry', async (t) => {
  let calls = 0;
  const { db, state, runner, add, begin } = await setup(t, {
    fetchWebsite: async (url) => {
      calls++;
      if (url.includes('tools1')) throw Object.assign(Error(), { code: 'ENOTFOUND' });
      if (url.includes('tools2')) throw new WebsiteHttpError(403);
      if (url.includes('tools3')) throw Object.assign(Error(), { code: 'CERT_HAS_EXPIRED' });
      if (url.includes('tools4')) throw new ShortWebsiteError();
      if (url.includes('tools5'))
        return { url, content: 'This domain is for sale', html, links: [], truncated: false };
      if (url.includes('tools6')) url = 'https://alternative-tools.de/';
      if (url.includes('tools7')) throw new HttpError(415, 'Unsupported content type');
      return { url, content, html, links: [], truncated: false };
    },
  });
  state.claudeWeek = 0;
  const id = await add();
  for (let i = 1; i <= 7; i++) await add(i);
  await begin(1);
  db.prepare(
    'UPDATE audit_queue SET attempts=1,retry_until=? WHERE project_id=1 AND lead_id=?',
  ).run(Date.now() + 10000, id);
  for (let i = 0; i < 10; i++) await runner.runNext();
  assert.equal(calls, 8);
  assert.equal(state.leases.length, 0);
  assert.equal(auditProgress(db).queued, 1);
  assert.equal(auditProgress(db).done, 7);
  assert.equal(auditProgress(db).failed, 4);
  assert.deepEqual(
    db
      .prepare(
        'SELECT state,attempts,retry_until FROM audit_queue WHERE project_id=1 AND lead_id=?',
      )
      .get(id),
    { state: 'queued', attempts: 1, retry_until: null },
  );
  assert.equal(db.prepare('SELECT count(*) FROM website_moves').pluck().get(), 1);
  assert.equal(db.prepare('SELECT count(*) FROM dna_sources').pluck().get(), 0);
  state.claudeWeek = 1;
  poolOf(db).looks.clear();
  await runner.runNext();
  assert.equal(calls, 9);
  assert.equal(auditProgress(db).checked, 1);
});

test('unavailable, capped, reserved, paused or held workers and people waiting spend no attempts', async (t) => {
  const { db, state, add, runner, begin } = await setup(t);
  await add();
  await begin();
  const pool = poolOf(db);
  const idle = async () => {
    await runner.runNext();
    assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
    assert.equal(state.reads, 1);
    assert.equal(state.leases.length, 0);
  };
  pauseAll(db, true);
  await idle();
  assert.match(auditProgress(db).waiting, /paused/);
  pauseAll(db, false);
  setWorkerControl(db, 'agy', { limit: 1 });
  pool.jobs = () => 1;
  await idle();
  assert.match(auditProgress(db).waiting, /concurrency limit/);
  pool.jobs = () => 0;
  pool.waiting.set('agy', 4);
  await idle();
  assert.match(auditProgress(db).waiting, /people waiting/);
  pool.waiting.clear();
  restAfter(db, 'agy', 'quota_reserved');
  await idle();
  worked(db, 'agy');
  state.capable = false;
  pool.looks.clear();
  await idle();
  state.capable = true;
  state.five = 0;
  pool.looks.clear();
  await idle();
  assert.match(auditProgress(db).waiting, /5-hour limit/);
  state.five = 0.1;
  pool.looks.clear();
  await idle();
  assert.match(auditProgress(db).waiting, /5-hour team reserve/);
  state.five = 1;
  pool.looks.clear();
  await refreshReaders(db);
  await delay(5);
  noteWeekly(db, 'agy', {
    used: 99,
    observedAt: now(),
    resetsAt: new Date(Date.now() + 5 * 86400000).toISOString(),
  });
  await idle();
  assert.match(auditProgress(db).waiting, /weekly/);
  forgetWeekly(db, 'agy');
  state.refuse = true;
  await runner.runNext();
  assert.equal(state.leases.length, 1);
  assert.equal(state.ops.length, 0);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
});

test('audit keep is independent of paused and remembered bulk holds, even after a live edit', async (t) => {
  const { db, state, add, runner, begin } = await setup(t);
  await add();
  db.exec(`INSERT INTO bulk_imports(id,project_id,owner_id,config,zone) VALUES(1,1,1,'{}','UTC');
    INSERT INTO bulk_import_runs(project_id,import_id,owner_id,config,pairs,status,scheduled_at,started_at)
    VALUES(1,1,1,'{"keep_weekly":{"workers":{"agy":0}}}','[]','checking',1,1);
    UPDATE bulk_import_runs SET paused=1`);
  state.week = 0.25;
  await begin();
  const keep = (agy: number) =>
    configureAudit(db, { config: { workers: ['agy'], keep_weekly: { workers: { agy } } } });
  keep(0);
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /weekly team reserve/);
  assert.equal(state.reads, 1);
  state.week = 0.4;
  poolOf(db).looks.clear();
  keep(20);
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /weekly hold \(20% kept\)/);
  assert.equal(state.reads, 1);
  assert.ok(heldBack(db, 'agy', 35, Date.now(), 30, true));
  db.exec(
    `UPDATE bulk_import_runs SET config='{"keep_weekly":{"workers":{"agy":35}}}' WHERE project_id=1`,
  );
  keep(0);
  assert.ok(weeklyBlocked(db, 'agy', Date.now()));
  await runner.runNext();
  assert.equal(auditProgress(db).checked, 1);
  assert.ok(weeklyBlocked(db, 'agy', Date.now()));
});

async function codexReader(t: TestContext, db: DB, extra = false) {
  const state = {
    calls: [] as {
      op: string;
      system: string;
      schema: unknown;
      input: { parts: { text: string }[] };
    }[],
    model: 'gpt-6-luna',
    refusal: false,
    used: 0,
  };
  const server = createServer(async (req, res) => {
    const send = (value: object, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/health')
      return send({
        auth: 'signed_in',
        healthy: true,
        auditReaders: true,
        slots: 2,
        usage: {
          weekly: {
            used: state.used,
            observedAt: now(),
            resetsAt: new Date(Date.now() + 86400000).toISOString(),
          },
        },
      });
    let body = '';
    for await (const chunk of req) body += chunk;
    const job = JSON.parse(body);
    if (job.op !== 'audit_codex') return send({ error: 'bad_request' }, 400);
    if (req.url === '/imt/lease') return send({ lease: 'c'.repeat(64) });
    state.calls.push(job);
    if (state.refusal) return send({ error: 'agy_failed', modelUnavailable: true }, 502);
    const id = Number(/RECORD (\d+)/.exec(job.input.parts[0].text)?.[1]);
    send({
      model: state.model,
      data: good(id),
      usage: { input: 50, output: 10, thinking: 0, cache_read: 0 },
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const token = 'b'.repeat(64);
  if (extra)
    writeFileSync(
      join(dirname(db.name), 'bridge-containers.json'),
      JSON.stringify([{ key: 'codex-2', url, token }]),
    );
  else Object.assign(process.env, { CODEX_BRIDGE_URL: url, CODEX_BRIDGE_TOKEN: token });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    delete process.env.CODEX_BRIDGE_URL;
    delete process.env.CODEX_BRIDGE_TOKEN;
  });
  return state;
}

test('Codex pairs with Gemini while Claude is exhausted and returns to Claude on renewal', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const codex = await codexReader(t, db);
  state.claudeWeek = 0;
  const id = await add();
  await add(2);
  await begin(1);
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_gemini']);
  assert.equal(codex.calls.length, 1);
  assert.equal(state.systems[0], auditPrompt);
  assert.equal(state.prompts[0], codex.calls[0].input.parts[0].text);
  const lead = activeCompany(db, 1, id)!;
  assert.equal(currentCheck(db, lead).checked, true);
  assert.deepEqual(
    auditReadings(db, lead).map((r) => r.model),
    ['agy/codex-gpt-6-luna', 'agy/gemini-4-neon-high'],
  );

  state.claudeWeek = 1;
  poolOf(db).looks.clear();
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_gemini', 'audit_sonnet']);
  assert.equal(codex.calls.length, 2);
});

test('two Gemini workers cannot supply both readings, even with spare slots', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  writeFileSync(
    join(dirname(db.name), 'bridge-containers.json'),
    JSON.stringify([{ key: 'agy-2', url: process.env.AGY_BRIDGE_URL, token: 'b'.repeat(64) }]),
  );
  state.claudeWeek = 0;
  const id = await add();
  await begin();
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /second reader family/);
  assert.equal(state.leases.length, 0);
  assert.equal(activeCompany(db, 1, id)!.check_id, null);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
});

test('an old agy bridge cannot pair Sonnet with Opus or run Gemini', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  state.gemini = false;
  await add();
  await begin();
  await runner.runNext();
  assert.equal(state.leases.length, 0);
  assert.match(auditProgress(db).waiting, /Gemini reader unavailable/);
  assert.equal(auditProgress(db).checked, 0);
});

test('Gemini and Codex each respect their own weekly hold while Claude is exhausted', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const codex = await codexReader(t, db);
  state.claudeWeek = 0;
  state.week = 0.4; // 10% usable after the 30% project reserve
  await add();
  await begin();
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /agy — weekly hold/);
  state.week = 1;
  codex.used = 99;
  poolOf(db).looks.clear();
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /codex — weekly hold/);
  assert.equal(codex.calls.length, 0);
  assert.equal(state.leases.length, 0);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
});

test('a different Gemini model cannot complete a pair with Codex', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const codex = await codexReader(t, db);
  state.claudeWeek = 0;
  state.geminiModel = 'gemini-4-neon-low';
  await add();
  await begin();
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_gemini']);
  assert.equal(codex.calls.length, 1);
  assert.match(auditProgress(db).waiting, /Unexpected audit model.*Gemini/);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM audit_readings').pluck().get(), 0);
});

test('Codex cannot report the Gemini model and count as a separate family', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const codex = await codexReader(t, db);
  codex.model = 'gemini-4-neon-high';
  state.claudeWeek = 0;
  await add();
  await begin();
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /Unexpected audit model.*Codex/);
  assert.equal(state.leases.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
});

test('disabling Gemini between readings cannot substitute Opus for a different family', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  state.afterFirst = () => configureAudit(db, { config: { families: ['claude', 'codex'] } });
  await add();
  await begin();
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet']);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM audit_readings').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
});

test('without Gemini enabled, two Codex bridges wait for Claude to renew', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const codex = await codexReader(t, db);
  const extra = await codexReader(t, db, true);
  configureAudit(db, { config: { families: ['claude', 'codex'] } });
  state.claudeWeek = 0;
  const id = await add();
  await begin();
  await runner.runNext();
  const date = new Date(state.renews).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  assert.ok(auditProgress(db).waiting.includes('agy — Claude weekly limit (renews ' + date + ')'));
  assert.equal(codex.calls.length, 0);
  assert.equal(extra.calls.length, 0);
  assert.equal(activeCompany(db, 1, id)!.check_id, null);
  assert.equal(auditProgress(db).working, 0);
  assert.equal(state.reads, 1);
  state.claudeWeek = 1;
  state.week = 0;
  poolOf(db).looks.clear();
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet']);
  assert.equal(codex.calls.length, 1);
  assert.equal(extra.calls.length, 0);
  assert.equal(codex.calls[0].system, auditPrompt);
  assert.deepEqual(codex.calls[0].schema, readerSchema({ ...input, id, answers: [] }));
  assert.equal(auditProgress(db).checked, 1);
  assert.equal(state.reads, 2);
  const models = ['agy/codex-gpt-6-luna', 'agy/claude-sonnet-5-5'];
  assert.deepEqual(
    currentCheck(db, { project_id: 1, id }).evidence.map((e) => e.model),
    models.flatMap((m) => [m, m]),
  );
});

test('an extra Codex bridge can read second after a worker edit, with the same blind input', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const extra = await codexReader(t, db, true);
  extra.model = 'default';
  await add();
  await begin();
  configureAudit(db, { config: { workers: ['agy'] } });
  state.afterFirst = () => configureAudit(db, { config: { workers: ['codex-2'] } });
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet']);
  assert.equal(extra.calls.length, 1);
  assert.equal(extra.calls[0].input.parts[0].text, state.prompts[0]);
  assert.equal(auditProgress(db).checked, 1);
});

test('a second bridge claiming the first model never produces a check', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const extra = await codexReader(t, db, true);
  extra.model = 'claude-sonnet-5-5';
  await add();
  await begin();
  configureAudit(db, { config: { workers: ['agy'] } });
  state.afterFirst = () => configureAudit(db, { config: { workers: ['codex-2'] } });
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /Unexpected audit model/);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM audit_journal').pluck().get(), 0);
});

test('Codex weekly exhaustion and model refusal wait without spending attempts', async (t) => {
  const { db, runner, add, begin } = await setup(t);
  const codex = await codexReader(t, db);
  await add();
  await begin();
  configureAudit(db, { config: { workers: ['codex'], keep_weekly: { percent: 0 } } });
  codex.used = 100;
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /weekly limit/);
  assert.equal(codex.calls.length, 0);
  codex.used = 0;
  configureAudit(db, { config: { workers: ['codex', 'agy'] } });
  codex.refusal = true;
  poolOf(db).looks.clear();
  await runner.runNext();
  assert.equal(codex.calls.length, 1);
  assert.match(auditProgress(db).waiting, /model access/);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
});

test('only project 1 runs by default, and the Manager may switch one paused project at a time', async (t) => {
  const { db, state, lead, runner, add, begin } = await setup(t);
  const other = await lead(
    { name: 'Other Company', website: 'https://other-company.de/', country: 'Kuwait' },
    2,
  );
  const allowed = await add();
  await begin();
  await runner.runNext();
  assert.equal(state.reads, 1);
  assert.equal(activeCompany(db, 2, other)!.check_id, null);
  assert.equal(currentCheck(db, { project_id: 1, id: allowed }).checked, true);
  assert.equal(auditProgress(db).queued, 0);
  assert.equal(auditProgress(db).project_id, 1);
  assert.equal(db.prepare('SELECT count(*) FROM audit_queue WHERE project_id=2').pluck().get(), 0);
  assert.throws(() => configureAudit(db, { ...start, project_id: 2 }), /Pause/);
  configureAudit(db, { ...start, running: false });
  assert.throws(() => configureAudit(db, { ...start, project_id: 999 }), /Active project/);
  configureAudit(db, { ...start, project_id: 2 });
  await runner.runNext();
  await runner.runNext();
  const progress = auditProgress(db);
  assert.equal(progress.project_id, 2);
  assert.equal(progress.total, 1);
  assert.equal(progress.queued, 1);
  assert.equal(progress.today, 0);
  assert.match(progress.waiting, /agy source/);
  assert.equal(state.reads, 2);
});

test('60 at once reserves the only free reader across ticks, even before the website returns', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fetches = 0;
  const { db, runner, add, begin, state } = await setup(t, {
    fetchWebsite: async (url) => {
      fetches++;
      await gate;
      return { url, content, html, links: [], truncated: false };
    },
  });
  state.occupied = state.slots - 1;
  for (let i = 0; i < 6; i++) await add(i);
  await begin(60);
  const first = runner.runNext();
  try {
    await until(() => fetches === 6);
    for (let i = 0; i < 3; i++) {
      const tick = runner.runNext();
      await delay(0);
      assert.equal(auditProgress(db).working, 6);
      await tick;
    }
    assert.equal(auditProgress(db).working, 6);
    assert.equal(auditProgress(db).queued, 0);
    assert.equal(fetches, 6);
    assert.equal(state.leases.length, 0);
  } finally {
    release();
    await first;
  }
  assert.equal(state.leases.length, 2);
  assert.equal(auditProgress(db).checked, 1);
  await runner.runNext();
  assert.equal(auditProgress(db).done, 2);
  assert.equal(state.leases.length, 4);
  assert.equal(state.peak, 1);
});

for (const [offline, atOnce] of [
  [false, 2],
  [false, 60],
  [true, 2],
  [true, 60],
] as const) {
  test(`audit (offline=${offline}) limits simultaneous page fetches at ${atOnce} and yields between linked pages`, async (t) => {
    let fetching = 0,
      peak = 0,
      pages = 0,
      missedYield = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting = new Set<string>();
    const { db, runner, add, begin, state } = await setup(t, {
      fetchWebsite: async (url) => {
        const { origin, pathname } = new URL(url);
        if (waiting.has(origin)) missedYield++;
        peak = Math.max(peak, ++fetching);
        pages++;
        if (pathname === '/') await gate;
        else await delay(5);
        fetching--;
        waiting.add(origin);
        setImmediate(() => waiting.delete(origin));
        const links = pathname === '/' ? [origin + '/about', origin + '/contact'] : [];
        return { url, content, html, links, truncated: false };
      },
    });
    const count = Math.min(atOnce, 15);
    state.slots = 20;
    if (offline) state.claudeWeek = 0;
    for (let i = 0; i < count; i++) await add(i);
    await begin(atOnce);
    const running = runner.runNext();
    try {
      await until(() => auditProgress(db).working === count && fetching >= Math.min(atOnce, 12));
      assert.equal(fetching, Math.min(atOnce, 12));
    } finally {
      release();
      await running;
    }
    assert.equal(peak, Math.min(atOnce, 12));
    assert.equal(pages, count * 3);
    assert.equal(missedYield, 0);
    assert.equal(state.leases.length, offline ? 0 : count * 2);
    assert.equal(auditProgress(db).done, offline ? 0 : count);
    assert.equal(auditProgress(db).queued, offline ? count : 0);
    assert.equal(auditProgress(db).failed, 0);
  });
}

test('pausing abandons queued websites and linked pages without contacting readers', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fetches = 0;
  const { db, runner, add, begin, state } = await setup(t, {
    fetchWebsite: async (url) => {
      fetches++;
      await gate;
      return { url, content, html, links: [url + 'contact'], truncated: false };
    },
  });
  state.slots = 13;
  for (let i = 0; i < 13; i++) await add(i);
  await begin(60);
  const running = runner.runNext();
  try {
    await until(() => auditProgress(db).working === 13 && fetches === 12);
    configureAudit(db, { running: false, at_once: 60 });
  } finally {
    release();
    await running;
  }
  assert.equal(fetches, 12);
  assert.equal(state.leases.length, 0);
  assert.equal(auditProgress(db).queued, 13);
});

test('one runner, two companies at once, lower worker cap wins', async (t) => {
  const { db, secrets, state, runner, add, begin } = await setup(t);
  for (let i = 0; i < 5; i++) await add(i);
  await begin();
  await Promise.all([runner.runNext(), createAuditRunner(db, secrets).runNext()]);
  assert.equal(state.peak, 2);
  assert.equal(state.ops.length, 4);
  assert.equal(auditProgress(db).queued, 3);
  const progress = auditProgress(db);
  assert.equal(progress.total, 5);
  assert.equal(progress.done, 2);
  assert.equal(progress.stages[4].done, 2);
  assert.ok(progress.companies_per_hour! > 0);
  assert.ok(progress.finish! > 0);
  setWorkerControl(db, 'agy', { limit: 1 });
  state.peak = 0;
  await runner.runNext();
  assert.equal(state.peak, 1);
  assert.equal(auditProgress(db).queued, 2);
});
for (const rejected of ['audit_sonnet', 'audit_gemini']) {
  test(
    'correct only the rejected ' + rejected + ' reading, with a fresh lease and blind peer',
    async (t) => {
      const { db, runner, add, begin, state } = await setup(t);
      await add();
      state.adjust = (line, op) => {
        if (op === rejected && state.ops.filter((o) => o === rejected).length === 1)
          line.emails.ok = [];
      };
      await begin();
      await runner.runNext();
      assert.deepEqual(state.ops, ['audit_sonnet', rejected, 'audit_gemini']);
      assert.equal(state.leases.length, 3);
      const correction = state.ops.lastIndexOf(rejected);
      state.systems.forEach((prompt, i) => {
        if (i === correction)
          assert.match(prompt, /Your last reply was rejected: Invalid address decision\. Fix it\./);
        else assert.equal(prompt, auditPrompt);
      });
      assert.equal(state.reads, 1);
      assert.equal(db.prepare('SELECT count(*) FROM audit_readings').pluck().get(), 2);
      assert.equal(auditProgress(db).checked, 1);
    },
  );
}

test('bad quotes get one correction then cool the model without a company failure', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.invalid = true;
  await begin();
  for (let i = 0; i < 4; i++) await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_sonnet', 'audit_opus', 'audit_opus']);
  assert.match(state.systems[1], /Your last reply was rejected: Invalid audit quote\. Fix it\./);
  assert.equal(state.reads, 2);
  assert.equal(auditProgress(db).failed, 0);
  assert.equal(auditProgress(db).queued, 1);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  assert.match(auditProgress(db).waiting, /invalid reply/);
  assert.doesNotMatch(auditProgress(db).waiting, /Invented|desk@/);
  assert.equal(auditRepairNote(db, { project_id: 1, id }), undefined);
  assert.equal(activeCompany(db, 1, id)!.check_id, null);
  assert.equal(db.prepare('SELECT count(*) FROM audit_journal').pluck().get(), 0);
});
test('a Claude container needs another family and a concurrent edit discards the pair', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.claude = true;
  const url = process.env.AGY_BRIDGE_URL!;
  writeFileSync(
    join(dirname(db.name), 'claude-containers.json'),
    JSON.stringify([{ url, token: 'a'.repeat(64) }]),
  );
  setWorkerControl(db, 'agy', { paused: true });
  setWorkerControl(db, workerName(url), { limit: 1 });
  await begin();
  await runner.runNext();
  assert.equal(state.leases.length, 0);
  const codex = await codexReader(t, db);
  poolOf(db).looks.clear();
  state.edit = true;
  await runner.runNext();
  assert.equal(state.ops.length, 1);
  assert.equal(activeCompany(db, 1, id)!.check_id, null);
  state.edit = false;
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_sonnet']);
  assert.equal(codex.calls.length, 2);
  assert.equal(auditProgress(db).checked, 1);
});
test('redirect is a review suggestion only and can be withdrawn', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.move = true;
  await begin();
  await runner.runNext();
  const l = activeCompany(db, 1, id)!;
  assert.equal(l.website, website);
  assert.equal(l.check_id, null);
  assert.equal(state.ops.length, 0);
  const pending = () =>
    db
      .prepare('SELECT count(*) FROM website_moves WHERE project_id=1 AND lead_id=? AND kept=0')
      .pluck()
      .get(id);
  assert.equal(pending(), 1);
  undoAudit(db, 1, id, l.check_id!);
  assert.equal(pending(), 0);
});
test('a later run can hold and undo the same redirect again without losing the first journal', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.move = true;
  await begin();
  for (let pass = 0; pass < 2; pass++) {
    if (pass) {
      // Simulate a new pass over the durable queue after the first hold was undone.
      db.prepare(
        "UPDATE audit_queue SET state='queued',attempts=0 WHERE project_id=1 AND lead_id=?",
      ).run(id);
      configureAudit(db, start);
    }
    await runner.runNext();
    await runner.runNext();
    assert.equal(auditProgress(db).position, 'Watching for repairs');
    assert.equal(auditProgress(db).held, 1);
    assert.equal(auditProgress(db).failed, 0);
    assert.equal(activeCompany(db, 1, id)!.check_id, null);
    undoAudit(db, 1, id, null);
    assert.equal(auditProgress(db).held, 0);
    assert.equal(
      db
        .prepare(
          'SELECT count(*) FROM audit_journal WHERE project_id=1 AND lead_id=? AND undone_at IS NOT NULL',
        )
        .pluck()
        .get(id),
      pass + 1,
    );
  }
});
test('widening the old limit on a database copy keeps every column, the lease and repair triggers', async (t) => {
  const { db } = fixture(t);
  const path = join(dirname(db.name), 'old-audit.db');
  await db.backup(path);
  const copy = new Database(path);
  try {
    const sql = copy
      .prepare("SELECT sql FROM sqlite_master WHERE name='audit_control'")
      .pluck()
      .get() as string;
    copy.exec(`
      DROP TABLE audit_control;
      ${sql.replace('BETWEEN 1 AND 60', 'BETWEEN 1 AND 4')};
      INSERT INTO audit_control(id,running,at_once,owner,expires,cursor,ceiling,started,last_error,waiting,project_id,config,repair_cursor)
      VALUES(1,1,4,'active',12345,12,30,100,'error','busy',2,'{"workers":["agy"]}',NULL);
    `);
    const row = () => copy.prepare('SELECT * FROM audit_control').all();
    const before = row();
    const columns = copy.pragma('table_info(audit_control)');
    assert.throws(() => copy.exec('UPDATE audit_control SET at_once=5'), /CHECK/);
    installDataAuditSchema(copy);
    assert.deepEqual(row(), before);
    assert.deepEqual(copy.pragma('table_info(audit_control)'), columns);
    copy.exec('UPDATE audit_control SET at_once=60');
    installDataAuditSchema(copy);
    assert.equal(auditProgress(copy).at_once, 60);
    for (const n of [0, 61])
      assert.throws(() => copy.exec('UPDATE audit_control SET at_once=' + n), /CHECK/);
    assert.equal(
      copy
        .prepare(
          "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name GLOB 'audit_change_*'",
        )
        .pluck()
        .get(),
      6,
    );
    assert.equal(copy.pragma('quick_check', { simple: true }), 'ok');
    assert.deepEqual(copy.pragma('foreign_key_check'), []);
  } finally {
    copy.close();
  }
});

test('the config migration preserves the audit lease and existing saved choices on reinstall', (t) => {
  const { db } = fixture(t);
  db.exec(
    "ALTER TABLE audit_control DROP COLUMN config; UPDATE audit_control SET running=1, owner='active',cursor=19",
  );
  installDataAuditSchema(db);
  assert.deepEqual(auditProgress(db).config, {
    families: ['claude', 'codex', 'gemini'],
    workers: null,
    keep_weekly: { percent: defaultKeepWeekly },
  });
  const config = { workers: ['agy'], keep_weekly: { percent: 0 } };
  configureAudit(db, { config });
  installDataAuditSchema(db);
  assert.deepEqual(auditProgress(db).config, {
    ...config,
    families: ['claude', 'codex', 'gemini'],
  });
  assert.deepEqual(db.prepare('SELECT running,owner,cursor FROM audit_control').get(), {
    running: 1,
    owner: 'active',
    cursor: 19,
  });
});

test('Manager controls reject invalid concurrency, support pause and refuse View as', async (t) => {
  const { app, db } = fixture(t);
  const path = '/api/settings/data-audit';
  const headers = {
    Cookie: 'innovista_session=' + '1'.repeat(64),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  };
  const put = (body: object) => request(app).put(path).set(headers).send(body);
  for (const at_once of [0, 1.5, 61]) await put({ ...start, at_once }).expect(400);
  await put({ ...start, at_once: 60 }).expect(200);
  assert.equal(auditProgress(db).at_once, 60);
  assert.deepEqual(auditProgress(db).config, {
    families: ['claude', 'codex', 'gemini'],
    workers: null,
    keep_weekly: { percent: defaultKeepWeekly },
  });
  for (const config of [
    { families: [] },
    { families: ['claude', 'claude'] },
    { families: ['gemini'] },
    { families: ['sonnet', 'codex'] },
    { workers: [] },
    { workers: ['agy', 'agy'] },
    { workers: ['computer'] },
    { keep_weekly: { workers: { codex: 91 } } },
    { keep_weekly: { percent: -1 } },
  ])
    await put({ config }).expect(400);
  const config = {
    families: ['claude', 'codex'],
    workers: ['agy', 'codex-2'],
    keep_weekly: { percent: 20, workers: { agy: 0 } },
  };
  await put({ config }).expect(200);
  await put(start).expect(200);
  assert.deepEqual(auditProgress(db).config, config);
  await put({ ...start, running: false }).expect(200);
  assert.equal(auditProgress(db).running, false);
  db.prepare(
    "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(2,'bda','BDA','researcher','unused',1,?)",
  ).run(now());
  db.exec('UPDATE sessions SET view_as_account_id=2');
  await request(app).get(path).set(headers).expect(403);
  await put(start).expect(403);
  await put({ config }).expect(403);
});

async function until(test: () => boolean, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!test()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for audit');
    await delay(10);
  }
}

for (const failure of ['website', 'interrupted', 'apply']) {
  test(
    failure +
      ' failure leaves the voided check intact, records the attempt and a separate repair note',
    async (t) => {
      const { db, state, runner, add, begin, app } = await setup(t);
      const id = await add();
      const lead = activeCompany(db, 1, id)!;
      const check = () => manualCheck(db, id);
      assert.equal(check().checked, true);
      db.prepare('UPDATE company_checks SET voided_at=? WHERE project_id=1 AND lead_id=?').run(
        now(),
        id,
      );
      const original = currentCheck(db, lead);
      assert.equal(original.checked, false);
      await begin();
      state.failure = failure;
      if (failure === 'interrupted')
        db.exec(
          "UPDATE audit_queue SET attempts=3,state='working'; UPDATE audit_control SET expires=0",
        );
      if (failure === 'apply')
        db.exec(
          "CREATE TRIGGER abort_audit BEFORE INSERT ON audit_journal BEGIN SELECT RAISE(ABORT,'private detail'); END",
        );
      for (let i = 0; i < 5; i++) {
        if (failure === 'website') db.exec('UPDATE audit_queue SET retry_at=0');
        await runner.runNext();
      }
      const attempts = failure === 'apply' ? 1 : 3;
      assert.deepEqual(db.prepare('SELECT state,attempts FROM audit_queue').get(), {
        state: 'failed',
        attempts,
      });
      assert.deepEqual(currentCheck(db, lead), original);
      assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 1);
      assert.equal(db.prepare('SELECT count(*) FROM dna_sources').pluck().get(), 0);
      const note = auditRepairNote(db, lead);
      assert.ok(note);
      assert.doesNotMatch(note, /private detail|desk@/);
      assert.equal(note, auditProgress(db).last_error);
      if (failure === 'apply') {
        assert.equal(state.ops.length, 2);
        assert.match(note, /could not be saved/);
        assert.match(note, /Review the company manually\./);
        assert.equal(
          db.prepare('SELECT count(*) FROM audit_readings WHERE check_id IS NULL').pluck().get(),
          2,
        );
      }
      const get = async (path: string) =>
        (
          await request(app)
            .get('/api/projects/1/leads' + path)
            .set('Cookie', 'innovista_session=' + '1'.repeat(64))
            .expect(200)
        ).body;
      const detail = (await get('/' + id)).company_check;
      assert.equal(detail.checked, false);
      assert.equal(detail.reason, note);
      const list = await get('?company_checked=repair');
      assert.equal((list.leads ?? list).length, 1);
      check();
      assert.equal(auditRepairNote(db, lead), undefined);
      const resolved = await get('?company_checked=repair');
      assert.equal((resolved.leads ?? resolved).length, 0);
    },
  );
}

test('screening cannot remove a denial or make an unrelated name prove a positive verdict', () => {
  const screened = {
    ...input,
    answers: [],
    pages: [
      {
        ...input.pages[0],
        proofText: 'Example Workshop makes tools. We do not claim that ' + country,
      },
    ],
  };
  const weak = verifyReader(screened, good(1));
  assert.equal(weak.proof.country, false);
  assert.match(combineReaders(screened, weak, weak).reason, /office/);
  const wrong = verifyReader(screened, { ...good(1), site: { v: 'own', src: 1, quote: country } });
  assert.equal(combineReaders(screened, wrong, wrong).site, false);
  assert.match(combineReaders(screened, wrong, wrong).reason, /belongs/);
});

test('a literal quote that does not prove the country leads to a hold before saving', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  // Both quotes exist on the cited page. The old reader accepted this and save threw 409.
  state.adjust = (line) => {
    line.country.quote = site;
  };
  await begin();
  await runner.runNext();
  const lead = activeCompany(db, 1, id)!;
  assert.equal(auditProgress(db).held, 1);
  assert.equal(auditProgress(db).failed, 0);
  assert.match(auditRepairNote(db, lead)!, /office/);
  assert.equal(currentCheck(db, lead).checked, false);
  assert.deepEqual(
    auditReadings(db, lead).map((r) => r.country_quote),
    [site, site],
  );
});

test('matching verdicts use only the supporting quote for each field, with the correct model', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.adjust = (line, op) => {
    if (op === 'audit_sonnet') line.site.quote = country;
    else line.country.quote = site;
  };
  await begin();
  await runner.runNext();
  const lead = activeCompany(db, 1, id)!;
  const check = currentCheck(db, lead);
  assert.equal(check.checked, true);
  assert.deepEqual(
    check.evidence.map((e) => [e.model, e.field, e.quote]),
    [
      ['agy/claude-sonnet-5-5', 'country', country],
      ['agy/gemini-4-neon-high', 'website', site],
    ],
  );
  assert.deepEqual(
    auditReadings(db, lead).map((r) => r.site_quote),
    [country, site],
  );
  undoAudit(db, 1, id, lead.check_id);
  assert.deepEqual(auditReadings(db, lead), []);
});

test('an agreed short name survives the saved check with its supporting reader and quote', async (t) => {
  const quote = 'Workshop makes precision tools.';
  const text = content.replace(site, quote);
  const { db, state, runner, lead, begin } = await setup(t, {
    fetchWebsite: async (url) => ({
      url,
      content: text,
      html: '<p>' + text + '</p>',
      links: [],
      truncated: false,
    }),
  });
  const id = await lead({ name: 'Workshop Manufacturing', country: 'France', website });
  state.adjust = (line, op) => {
    line.site.quote = op === 'audit_gemini' ? quote : country;
  };
  await begin();
  await runner.runNext();
  const check = currentCheck(db, activeCompany(db, 1, id)!);
  assert.equal(check.checked, true);
  const sites = check.evidence.filter((e) => e.field === 'website');
  assert.equal(sites.length, 1);
  assert.equal(sites[0].model, 'agy/gemini-4-neon-high');
  assert.equal(sites[0].quote, quote);
  assert.equal(sites[0].other_name?.name.toLowerCase(), 'workshop');
});

test('a site disagreement keeps both scrubbed readings private to Managers and assigned BDAs', async (t) => {
  const { db, state, runner, add, begin, app } = await setup(t);
  const id = await add();
  state.adjust = (line, op) => {
    line.why = 'Check ' + op + ' ' + email + ' or +33 123 456 789';
    line.fix.city = email;
    if (op === 'audit_gemini') {
      line.site.v = 'other';
      line.country.v = 'no';
      line.country.actual = 'Germany ' + email;
      line.emails = { ok: [], bad: [[email, 'private bad decision']] };
    }
  };
  await begin();
  await runner.runNext();
  const lead = activeCompany(db, 1, id)!;
  assert.equal(currentCheck(db, lead).checked, false);
  assert.match(auditRepairNote(db, lead)!, /belongs/);
  assert.equal(db.prepare('SELECT count(*) FROM dna_sources').pluck().get(), 0);
  installDataAuditSchema(db);
  const rows = db
    .prepare(
      'SELECT * FROM audit_readings WHERE project_id=1 AND lead_id=? AND check_id=? ORDER BY rowid',
    )
    .all(id, lead.check_id) as Record<string, unknown>[];
  assert.deepEqual(
    rows.map((r) => [
      r.site_v,
      r.site_src,
      r.country_v,
      r.country_src,
      r.emails_ok_count,
      r.emails_bad_count,
    ]),
    [
      ['own', 1, 'yes', 1, 1, 0],
      ['other', 1, 'no', 1, 0, 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(rows), /desk@|123 456|private bad|shipyards|secret text/);
  assert.deepEqual(auditReadings(db, { ...lead, project_id: 2 }), []);
  for (const [account, role] of [
    [2, 'researcher'],
    [3, 'sales'],
  ] as const) {
    db.prepare(
      "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(?,?,?,?,'unused',1,?)",
    ).run(account, role, role, role, now());
    db.prepare(
      'INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,?,1,?)',
    ).run(account, now());
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(account).repeat(64)), account, Date.now() + 3600000);
  }
  const detail = async (account: number) =>
    (
      await request(app)
        .get('/api/projects/1/leads/' + id)
        .set('Cookie', 'innovista_session=' + String(account).repeat(64))
        .expect(200)
    ).body;
  const manager = await detail(1);
  const bda = await detail(2);
  assert.equal(bda.stage, 'NEW');
  assert.deepEqual(bda.company_check.recipients, []);
  assert.deepEqual(bda.company_check.evidence, []);
  assert.deepEqual(bda.company_check.readings, manager.company_check.readings);
  assert.equal(bda.company_check.readings.length, 2);
  assert.doesNotMatch(JSON.stringify(bda.company_check), /desk@|123 456|fix_json|actual/);
  const sales = await detail(3);
  assert.ok(sales.contact_locked);
  assert.equal(sales.company_check.readings, undefined);
  assert.equal(sales.company_check.reason, 'Review required.');
  db.exec('UPDATE sessions SET view_as_account_id=3 WHERE account_id=1');
  assert.equal((await detail(1)).company_check.readings, undefined);
  const { CompanyCheck } = await import('../src/CompanyCheck');
  const panel = renderToStaticMarkup(
    h(CompanyCheck, { lead: bda, base: '', writable: true, refresh() {} }),
  );
  assert.match(
    panel,
    /Reader verdicts.*How reader verdicts work.*Reader 1 · Claude · agy\/claude-sonnet-5-5.*Check audit_sonnet.*Reader 2 · Gemini · agy\/gemini-4-neon-high.*Different company.*Check audit_gemini/,
  );
  assert.ok(panel.includes(site) && panel.includes(country));
  db.prepare('UPDATE leads SET contacts_erased_at=? WHERE project_id=1 AND id=?').run(now(), id);
  assert.deepEqual(auditReadings(db, lead), []);
  assert.equal(db.prepare('SELECT count(*) FROM audit_readings').pluck().get(), 0);
});

test('a verified pair can still record an unclear verdict', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.unclear = true;
  await begin();
  await runner.runNext();
  assert.equal(state.ops.length, 2);
  assert.equal(auditProgress(db).held, 1);
  assert.equal(auditProgress(db).failed, 0);
  assert.equal(
    db
      .prepare('SELECT result FROM company_checks WHERE project_id=1 AND lead_id=?')
      .pluck()
      .get(id),
    'unclear',
  );
  assert.match(auditRepairNote(db, { project_id: 1, id })!, /office/);
});

test('only a model refusal in a failed audit response signals missing access', async () => {
  // @ts-expect-error The Claude bridge ships as standalone JavaScript.
  const { modelAccessError } = await import('../scripts/claude-ask.mjs');
  const line = (status: string, response: string) =>
    JSON.stringify({ event: 'result', result: { status, response } });
  for (const message of [
    'Forbidden',
    'Not authorized',
    'Permission_denied',
    'Access denied to file',
    'No access',
  ]) {
    assert.equal(modelAccessError.test(message), false);
    assert.throws(
      () => parseAgyOutput(line('FAILED', message), true, true),
      /Invalid agy response/,
    );
  }
  for (const message of [
    'Model access denied',
    "You don't have access to this model",
    'Not authorized to use claude-sonnet-5-5',
    'Opus is unavailable',
    'Unknown model',
  ]) {
    assert.equal(modelAccessError.test(message), true);
    assert.throws(() => parseAgyOutput(line('FAILED', message), true, true), ModelAccessError);
  }
  const denied = line('FAILED', 'You do not have access to this model.');
  assert.throws(() => parseAgyOutput(denied, true, true), ModelAccessError);
  assert.throws(() => parseAgyOutput(denied, true), /Invalid agy response/);
  assert.throws(
    () => parseAgyOutput(line('FAILED', 'Worker crashed'), true, true),
    /Invalid agy response/,
  );
  assert.throws(
    () => parseAgyOutput(line('SUCCESS', 'Unknown model'), true, true),
    /Missing structured output/,
  );
});

test('a model refusal expires after 45 minutes even with unchanged health polls', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  await add();
  await begin();
  // Finish at SQLite's real clock so fresh evidence is not dated in the future.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() - 45 * 60_000 });
  state.failure = 'access';
  await runner.runNext();
  await runner.runNext();
  state.failure = '';
  t.mock.timers.tick(45 * 60_000 - 1);
  await runner.runNext();
  assert.match(auditProgress(db).waiting, /model/i);
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_opus']);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  t.mock.timers.tick(1);
  await runner.runNext();
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_opus', 'audit_sonnet', 'audit_gemini']);
  assert.equal(auditProgress(db).checked, 1);
});

for (const failure of ['access', 'unexpected']) {
  test(
    failure + ' blocks only audit use until worker health changes, without spending attempts',
    async (t) => {
      const { db, state, runner, add, begin } = await setup(t);
      await add();
      await begin();
      state.failure = failure;
      await runner.runNext();
      await runner.runNext();
      assert.match(auditProgress(db).waiting, /model/i);
      state.failure = '';
      poolOf(db).looks.clear();
      await runner.runNext();
      assert.deepEqual(state.ops, ['audit_sonnet', 'audit_opus']);
      assert.match(auditProgress(db).waiting, /model/i);
      assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
      assert.equal(auditProgress(db).failed, 0);
      assert.equal(poolOf(db).rest.size, 0);
      state.capable = false;
      poolOf(db).looks.clear();
      await runner.runNext();
      state.capable = true;
      poolOf(db).looks.clear();
      await runner.runNext();
      assert.equal(auditProgress(db).checked, 1);
    },
  );
}

for (const timeout of [false, true]) {
  test(
    'second reader respects the limit and ' +
      (timeout ? 'requeues on expiry' : 'keeps the first answer'),
    async (t) => {
      const { db, state, runner, add, begin } = await setup(t);
      const saved = { ...readerWait };
      t.after(() => {
        Object.assign(readerWait, saved);
      });
      Object.assign(readerWait, { pollMs: 10, maxMs: timeout ? 150 : 3000 });
      await add();
      await begin();
      setWorkerControl(db, 'agy', { limit: 1 });
      const pool = poolOf(db);
      state.afterFirst = () => {
        pool.jobs = () => 1;
      };
      const running = runner.runNext();
      await until(() => auditProgress(db).waiting.includes('Second reader'));
      assert.deepEqual(state.ops, ['audit_sonnet']);
      assert.equal(auditProgress(db).working, 1);
      if (!timeout) pool.jobs = () => 0;
      await running;
      if (timeout) {
        assert.equal(auditProgress(db).queued, 1);
        assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
        assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 0);
        pool.jobs = () => 0;
        state.afterFirst = () => {};
        await runner.runNext();
      }
      assert.deepEqual(state.ops, [
        ...(timeout ? ['audit_sonnet'] : []),
        'audit_sonnet',
        'audit_gemini',
      ]);
      assert.equal(auditProgress(db).checked, 1);
    },
  );
}

test('a timestamp touch does not discard a finished reading', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  await add();
  await begin();
  state.touch = true;
  await runner.runNext();
  assert.equal(state.ops.length, 2);
  assert.equal(auditProgress(db).checked, 1);
});

test('the scheduler waits one second for queued work and five seconds with nothing left to assign', async (t) => {
  const f = fixture(t);
  await f.lead({ country: 'Oman' });
  configureAudit(f.db, start);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = createAuditRunner(f.db, f.secrets).start();
  t.after(stop);
  await delay(0);
  assert.equal(auditProgress(f.db).queued, 1);
  t.mock.timers.tick(999);
  assert.equal(auditProgress(f.db).held, 0);
  t.mock.timers.tick(1);
  await delay(0);
  assert.equal(auditProgress(f.db).held, 1);
  t.mock.timers.tick(4999);
  assert.equal(auditProgress(f.db).running, true);
  t.mock.timers.tick(1);
  assert.equal(auditProgress(f.db).position, 'Watching for repairs');
});

test('a worker limit delays the next tick five seconds even with a company in progress', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  state.slow = await add();
  await add(2);
  await begin();
  setWorkerControl(db, 'agy', { limit: 1 });
  let release!: () => void;
  state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = runner.start();
  try {
    await until(() => state.active === 1);
    assert.match(auditProgress(db).waiting, /concurrency limit/);
    setWorkerControl(db, 'agy', { limit: 2 });
    t.mock.timers.tick(4999);
    await delay(0);
    assert.equal(auditProgress(db).working, 1);
    t.mock.timers.tick(1);
    await until(() => auditProgress(db).working === 2);
  } finally {
    release();
    stop();
  }
});

test('a free slot starts the next company while a slow company is still being read', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  state.slow = await add();
  await add(2);
  await add(3);
  await begin();
  let release!: () => void;
  state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stop = runner.start();
  try {
    await until(() => auditProgress(db).done === 2, 8000);
    assert.equal(state.peak, 2);
    assert.equal(auditProgress(db).working, 1);
    assert.equal(activeCompany(db, 1, state.slow)!.check_id, null);
    release();
    await until(() => auditProgress(db).done === 3);
  } finally {
    release();
    stop();
  }
});

test('pause immediately releases working rows and a late answer cannot complete the resumed claim', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  state.slow = await add();
  await begin();
  let release!: () => void;
  state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = runner.runNext();
  await until(() => state.ops.length === 1);
  configureAudit(db, { ...start, running: false });
  assert.equal(auditProgress(db).working, 0);
  assert.equal(auditProgress(db).queued, 1);
  assert.equal(db.prepare('SELECT attempts FROM audit_queue').pluck().get(), 0);
  configureAudit(db, start);
  state.slow = 0;
  const resumed = runner.runNext();
  await until(() => state.ops.length >= 2);
  release();
  await Promise.all([running, resumed]);
  assert.equal(auditProgress(db).checked, 1);
  assert.equal(db.prepare('SELECT count(*) FROM company_checks').pluck().get(), 1);
  assert.deepEqual(state.ops, ['audit_sonnet', 'audit_sonnet', 'audit_gemini']);
});

test('identical proof reuses the page, source ID changes alone reuse DNA, and undo preserves the page', async (t) => {
  const { db, state, runner, add, begin } = await setup(t);
  const id = await add();
  state.dna = true;
  state.keep = true;
  const run = db
    .prepare(
      "INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at) VALUES(1,?,'[]','[]','agy','old','Tester',?)",
    )
    .run(id, now()).lastInsertRowid;
  db.prepare(
    "INSERT INTO dna_answers(run_id,question_id,question_key,found,answer,evidence_json) VALUES(?,1,'offer',1,?,?)",
  ).run(run, site, JSON.stringify([{ source_id: 99, quote: site }]));
  const page = upsertDnaSource(db, {
    projectId: 1,
    leadId: id,
    kind: 'website',
    url: website,
    title: 'Old',
    text: content,
    maxSourceChars: 5000,
    fetchedAt: '2024-01-01T00:00:00Z',
  });
  await begin();
  await runner.runNext();
  const lead = activeCompany(db, 1, id)!;
  assert.equal(lead.run, run);
  assert.equal(currentCheck(db, lead).checked, true);
  const pages = () =>
    db.prepare('SELECT id,superseded_at FROM dna_sources WHERE project_id=1 AND lead_id=?').all(id);
  assert.deepEqual(pages(), [{ id: page.id, superseded_at: null }]);
  assert.equal(
    db.prepare("SELECT count(*) FROM audit_events WHERE action='lead.dna_checked'").pluck().get(),
    0,
  );
  undoAudit(db, 1, id, lead.check_id);
  assert.deepEqual(pages(), [{ id: page.id, superseded_at: null }]);
  assert.equal(
    db.prepare('SELECT count(*) FROM lead_website_emails WHERE not_seen_at IS NULL').pluck().get(),
    0,
  );
});

test('View as omits the card and bulk progress always has a positive maximum covering done', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, context);
    },
  });
  try {
    const { DataAudit } = await import('../src/DataAudit');
    const { ViewAsContext } = await import('../src/viewAsContext');
    const { BulkProgress } = await import('../src/BulkProgress');
    const value = { viewAs: { id: 2 } } as import('../src/viewAsContext').ViewAsContextValue;
    assert.match(renderToStaticMarkup(h(DataAudit)), /Data audit/);
    assert.equal(renderToStaticMarkup(h(ViewAsContext.Provider, { value }, h(DataAudit))), '');
    const progress = (total: number, done: number) =>
      renderToStaticMarkup(h(BulkProgress, { label: 'Run', total, done }));
    assert.match(progress(0, 0), /max="1"/);
    assert.match(progress(2, 3), /max="3"/);
    assert.match(progress(10, 3), /max="10"/);
  } finally {
    hooks.deregister();
  }
});
