import { gzipSync } from 'node:zlib';
import type { Lead } from '../shared/types';
import { isDnaExampleWebsite } from '../shared/dna';
import { extractContacts } from '../shared/contact-extract';
import { type Answer, type ReaderInput, combineReaders } from './audit-reader';
import { identityVersion, latestDna, provenAddress } from './company-check';
import { pageKey, readSite } from './crawl';
import { audit, hash, now, websiteKey, type DB } from './database';
import { insertDnaAnswers } from './dna';
import { quoteMatchesSource } from './dna-proof';
import {
  canonicalSourceUrl,
  createGuardedCompanyFetch,
  getDnaLimits,
  isProfileSiteUrl,
  upsertDnaSource,
  type CollectSourcesOptions,
} from './dna-sources';
import { providerPrivacy, providerScreen } from './email-projection';
import { safeWebsiteUrl } from './enrich';
import { expiredWebsiteCertificate, ShortWebsiteError, WebsiteHttpError } from './network';
import { supplementText } from './website-fallback';
import { publishedHtml } from './published-html';
import { recordCompanyCheck } from './record-company-check';
import { evidenceText } from './visible-text';
import { websiteDecision } from './website-decision';
import { saveWebsiteEmails } from './website-emails';
import { suggestAuditMove, websiteIssues } from './website-moves';
import { maxActiveAddresses, plainHtml } from './website-publication';
import { HttpError } from './validation';

export type Company = Lead & {
  contacts_erased_at: string | null;
  run: number | null;
  check_id: number | null;
  identity_changed_at: string | null;
};
export function activeCompany(db: DB, p: number, id: number) {
  return db
    .prepare(
      `SELECT l.*, ${latestDna} run,
   (SELECT max(c.id) FROM company_checks c WHERE c.project_id=l.project_id AND c.lead_id=l.id) check_id
   FROM leads l JOIN projects p ON p.id=l.project_id WHERE l.project_id=? AND l.id=?
   AND l.archived_at IS NULL AND p.archived_at IS NULL`,
    )
    .get(p, id) as Company | undefined;
}

function answerRows(db: DB, l: Company) {
  if (!l.run) return [];
  return db
    .prepare(
      `SELECT question_id,question_key,answer,found,evidence_json
 FROM dna_runs r JOIN dna_answers a ON a.run_id=r.id
 WHERE r.project_id=? AND r.lead_id=? AND r.id=? ORDER BY a.id`,
    )
    .all(l.project_id, l.id, l.run) as (Omit<Answer, 'evidence'> & { evidence_json: string })[];
}

function answersOf(db: DB, l: Company) {
  return answerRows(db, l).map(({ evidence_json, ...a }): Answer => ({
    ...a,
    evidence: JSON.parse(evidence_json),
  }));
}

function sources(db: DB, l: Company) {
  return db
    .prepare(
      `SELECT id,url,fetched_at,content_hash FROM dna_sources WHERE project_id=? AND lead_id=?
 AND kind='website' AND superseded_at IS NULL ORDER BY id`,
    )
    .all(l.project_id, l.id) as { id: number; url: string }[];
}
function sightings(db: DB, l: Company) {
  return db
    .prepare(
      `SELECT id,source_url,found_at,last_seen_at,not_seen_at,publication_pending FROM lead_website_emails
 WHERE project_id=? AND lead_id=? ORDER BY id`,
    )
    .all(l.project_id, l.id) as {
    id: number;
    source_url: string;
    found_at: string;
    last_seen_at: string | null;
    not_seen_at: string | null;
    publication_pending: number | null;
  }[];
}
// A digest only. No copied personal fields or page text in the journal.
export function companyVersion(db: DB, l: Company) {
  return hash(
    JSON.stringify([
      l.revision,
      identityVersion(l),
      l.city,
      l.industry,
      l.contacts_erased_at,
      l.run,
      l.check_id,
      answerRows(db, l),
      sources(db, l),
      sightings(db, l),
      db
        .prepare(
          'SELECT previous,website,kept FROM website_moves WHERE project_id=? AND lead_id=? ORDER BY website',
        )
        .all(l.project_id, l.id),
    ]),
  );
}

export type Transport = Pick<CollectSourcesOptions, 'fetchWebsite' | 'fetchText' | 'robotsRequest'>;

export class AuditWebsiteFailure extends Error {
  constructor(
    readonly retry: boolean,
    message: string,
  ) {
    super(message);
  }
}

function websiteFailure(error: unknown, website: string) {
  const failure = error as NodeJS.ErrnoException & { hostname?: string };
  if (failure?.code === 'CERT_HAS_EXPIRED')
    throw new AuditWebsiteFailure(false, expiredWebsiteCertificate);
  if (error instanceof ShortWebsiteError) throw new AuditWebsiteFailure(false, error.message);
  if (
    failure?.code === 'ENOTFOUND' &&
    (!failure.hostname || failure.hostname === new URL(website).hostname)
  )
    return {
      reason: "The website address does not exist any more. Find the company's current website.",
      move: undefined,
    };
  const status =
    error instanceof WebsiteHttpError
      ? error.remoteStatus
      : error instanceof HttpError
        ? error.status
        : 0;
  if (status === 403)
    throw new AuditWebsiteFailure(
      false,
      'The website blocks automated reading. Check it in a browser.',
    );
  if (
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    /^(ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|ABORT_ERR|UND_ERR_CONNECT_TIMEOUT)$/.test(
      failure?.code ?? '',
    ) ||
    failure?.name === 'TimeoutError' ||
    failure?.name === 'AbortError' ||
    /^(timeout|timed out|deadline reached)$/i.test(failure?.message ?? '')
  )
    throw new AuditWebsiteFailure(true, 'The website timed out or was temporarily unavailable.');
  throw error;
}

async function readAuditSite(
  l: Company,
  limits: ReturnType<typeof getDnaLimits>,
  transport: Transport,
) {
  let move: string | undefined;
  // No writes during the crawl. In particular, companyLanding normally applies some redirects.
  const guarded = await createGuardedCompanyFetch(l.website, {
    ...transport,
    deferRetries: true,
    fallbackLimit: limits.pageLimit - 1,
    includeHtml: true,
    maxBytes: limits.maxHtmlBytes,
    maxContentLength: limits.maxSourceChars,
    deadline: Date.now() + 120000,
    landing(page) {
      if (page.status && page.status >= 400) throw new WebsiteHttpError(page.status);
      const decision = websiteDecision(l.website, page.url, l.name, page.content);
      if (decision === 'same') return;
      if (decision === 'refuse') return websiteIssues.refuse;
      move = page.url;
      return websiteIssues.ask;
    },
  });
  // readSite normally absorbs homepage errors and can retry immediately. The
  // queue schedules those retries. Linked pages remain best effort.
  const home = await guarded.fetchPage(guarded.startUrl.href).catch((error) => {
    if (move || guarded.websiteIssue === websiteIssues.refuse) return;
    throw error;
  });
  if (!home) return { reason: guarded.websiteIssue!, move };
  const attempted = home.fallbackAttempts ?? [];
  const seen = new Set([guarded.startUrl.href, ...attempted].map(pageKey));
  const { pages } = await readSite(home, guarded.fetchPage, {
    limit: limits.pageLimit - 1 - attempted.length,
    isAllowed: url => !seen.has(pageKey(url)) && guarded.isAllowed(url),
  });
  return { pages };
}

export async function collectAudit(db: DB, l: Company, transport: Transport = {}) {
  if (isDnaExampleWebsite(l.website) || isProfileSiteUrl(l.website))
    return { reason: 'Save the company’s own website.' };
  const limits = getDnaLimits(db);
  const site = await readAuditSite(l, limits, transport).catch((error) =>
    websiteFailure(error, l.website),
  );
  if (!('pages' in site) || !site.pages) return { reason: site.reason, move: site.move };
  const { pages } = site;
  const screen = providerScreen(providerPrivacy(db, l));
  const hide = (s: string) =>
    screen(s).replace(/\[(?:redacted|email|phone|name|hidden [a-z]+)\]/gi, '[...]');
  const emails = new Map<string, string>();
  const seen = new Set<string>();
  const stamp = now();
  const fresh = pages.flatMap(({ page, category }) => {
    const url = canonicalSourceUrl(page.url);
    if (seen.has(url) || (page.status && !(page.status >= 200 && page.status < 300))) return [];
    seen.add(url);
    const plain = page.contentType === 'text/plain';
    const html = plain ? plainHtml(page.content) : page.html;
    if (!html) return [];
    const visible = plain ? page.content : evidenceText(html);
    const proof = (page.supplemented && !plain ? supplementText(html, visible) : visible)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limits.maxSourceChars);
    if (!proof) return [];
    const htmlGz = plain ? null : gzipSync(html);
    if (htmlGz && htmlGz.length > limits.maxHtmlBytes) return [];
    if (!l.contacts_erased_at)
      for (const { value } of extractContacts([{ url, html: publishedHtml(html) }], l).emails) {
        if (emails.size < maxActiveAddresses) emails.set(value.toLowerCase(), safeWebsiteUrl(url));
      }
    return [
      {
        url,
        html,
        source: {
          projectId: l.project_id,
          leadId: l.id,
          kind: 'website' as const,
          url,
          title: hide(page.title ?? ''),
          pageKind: category,
          acceptedForHost: websiteKey(l.website),
          htmlGz,
          contentType: plain ? 'text/plain' : 'text/html',
          text: proof,
          httpStatus: page.status ?? 200,
          fetchedAt: stamp,
          maxSourceChars: limits.maxSourceChars,
          keepVerdict: true,
          preservePrevious: true,
        },
      },
    ];
  });
  if (!fresh.length) throw Error('No fresh proof');
  // Reader numbers are local to this crawl. Resolve them to immutable page IDs only at commit.
  const proof = fresh.map(({ source }, i) => ({
    id: i + 1,
    title: source.title,
    url: safeWebsiteUrl(source.url),
    text: hide(source.text),
  }));
  const answers = answersOf(db, l).map((a) => ({
    ...a,
    answer: hide(a.answer),
    evidence: a.found
      ? a.evidence.map((e) => {
          const quote = hide(e.quote);
          return {
            source_id: quote.includes('[...]')
              ? 0
              : (proof.find((p) => quoteMatchesSource(quote, p.text))?.id ?? 0),
            quote,
          };
        })
      : [],
  }));
  const input: ReaderInput = {
    id: l.id,
    run: l.run,
    record: [
      'RECORD ' + l.id,
      'name: ' + hide(l.name),
      'website: ' + safeWebsiteUrl(l.website),
      'country: ' + hide(l.country),
      'city: ' + hide(l.city),
      'industry: ' + hide(l.industry),
    ].join('\n'),
    emails: [...emails].map(([email, source_url]) => ({ email, source_url })),
    pages: proof,
    answers,
  };
  return { data: { fresh, input, stamp } };
}

type Data = NonNullable<Awaited<ReturnType<typeof collectAudit>>['data']>;
type Result = ReturnType<typeof combineReaders>;
type Models = readonly [string, string];
type Outcome = {
  reason: string;
  move?: string;
  reading?: { data: Data; result: Result; models: Models };
};
type Journal = {
  models?: Models;
  added: number[];
  retired: number[];
  before: ReturnType<typeof sightings>;
  refreshed?: boolean;
  move: string | null;
  run: number | null;
  replaced: boolean;
};

function appendRun(
  db: DB,
  l: Company,
  original: number,
  ids: number[],
  answers: Answer[],
  models: Models,
) {
  const insert = db
    .prepare(
      `INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,website_issue,provider,model,created_by,created_at)
 SELECT project_id,lead_id,?,questions_json,'','agy',?,'Data audit',? FROM dna_runs
 WHERE project_id=? AND lead_id=? AND id=?`,
    )
    .run(JSON.stringify(ids), models.join(' + '), now(), l.project_id, l.id, original);
  if (!insert.changes) throw Error('Missing DNA');
  const run = Number(insert.lastInsertRowid);
  insertDnaAnswers(db, run, answers);
  audit(
    db,
    l.project_id,
    'Data audit',
    'lead.dna_checked',
    `DNA replaced for company #${l.id} (${ids.length} sources, ${answers.filter((a) => a.found).length}/${answers.length} answered).`,
    null,
  );
  return run;
}

function answerContent(answers: Answer[]) {
  return JSON.stringify(
    answers.map((a) => [
      a.question_id,
      a.question_key,
      a.found,
      a.answer,
      a.evidence.map((e) => e.quote),
    ]),
  );
}

// Real checks have positive IDs. Keep the original hold at zero and count down for later holds.
function latestHoldKey(db: DB, p: number, id: number) {
  return db
    .prepare(
      'SELECT min(check_id) FROM audit_journal WHERE project_id=? AND lead_id=? AND check_id<=0',
    )
    .pluck()
    .get(p, id) as number | null;
}

// Caller owns the immediate queue transaction. No pages, checks or journal can commit separately.
export function applyAudit(db: DB, l: Company, outcome: Outcome) {
  const { project_id: p, id } = l;
  const base = { project_id: p, lead_id: id, method: 'reader' as const };
  const journal: Journal = {
    models: outcome.reading?.models,
    added: [],
    retired: [],
    before: [],
    move: null,
    run: l.run,
    replaced: false,
  };
  const { reason } = outcome;
  if (outcome.move) journal.move = suggestAuditMove(db, l, outcome.move);
  if (outcome.reading?.result.site) {
    const {
      data: { fresh, stamp },
      result,
      models,
    } = outcome.reading;
    const previous = sources(db, l);
    journal.before = sightings(db, l);
    journal.refreshed = true;
    const ids: number[] = [];
    for (const { source } of fresh) {
      const saved = upsertDnaSource(db, source);
      ids.push(saved.id);
      if (saved.inserted) journal.added.push(saved.id);
      if (saved.superseded) {
        const prior = previous
          .slice()
          .reverse()
          .find((s) => s.url === source.url);
        if (prior) journal.retired.push(prior.id);
      }
    }
    saveWebsiteEmails(
      db,
      p,
      id,
      fresh.map(({ url, html }) => ({ url, html, fetched_at: stamp })),
      stamp,
    );
    const resolve = (i: number, q: string) => {
      if (!quoteMatchesSource(q, fresh[i - 1].source.text)) throw Error('Quote is hidden');
      return ids[i - 1];
    };
    let run = l.run;
    if (run) {
      const screen = providerScreen(providerPrivacy(db, l));
      const answers = result.answers.map((a) => {
        if (a.found && screen(a.answer) !== a.answer) throw Error('Private answer');
        return {
          ...a,
          evidence: a.evidence.map((e) => ({ ...e, source_id: resolve(e.source_id, e.quote) })),
        };
      });
      if (answerContent(answers) !== answerContent(answersOf(db, l))) {
        run = appendRun(db, l, run, ids, answers, models);
        journal.replaced = true;
      }
    }
    if (!reason) {
      const recipients = result.recipients.filter((e) => provenAddress(db, l, e, stamp));
      const evidence = result.readings.flatMap((r, reader) =>
        [r.site, r.country].map(({ src, quote }, i) => ({
          model: models[reader],
          field: i ? ('country' as const) : ('website' as const),
          url: fresh[src - 1].url,
          source_id: resolve(src, quote),
          quote,
        })),
      );
      const check = recordCompanyCheck(db, {
        ...base,
        result: 'checked',
        dna_confirmed: true,
        dna_run_id: run,
        recipients,
        evidence,
      });
      if (!check.checked) throw Error('Check no longer stands');
    }
  }
  if (!reason && !outcome.reading?.result.site) throw Error('Missing reader pair');
  if (reason && outcome.reading) recordCompanyCheck(db, { ...base, result: 'unclear', reason });
  const after = activeCompany(db, p, id)!;
  db.prepare(
    `INSERT INTO audit_journal(project_id,lead_id,check_id,undo_json,version,created_at) VALUES(?,?,?,?,?,?)`,
  ).run(
    p,
    id,
    outcome.reading ? after.check_id : (latestHoldKey(db, p, id) ?? 1) - 1,
    JSON.stringify(journal),
    companyVersion(db, after),
    now(),
  );
  return reason ? 'held' : 'checked';
}

// Compensate without deleting history or granting a previous check by code.
export function undoAudit(db: DB, p: number, id: number, check: number | null) {
  db.transaction(() => {
    const key = check || latestHoldKey(db, p, id);
    const row = db
      .prepare(
        'SELECT undo_json,version FROM audit_journal WHERE project_id=? AND lead_id=? AND check_id=? AND undone_at IS NULL',
      )
      .get(p, id, key) as { undo_json: string; version: string } | undefined;
    const l = activeCompany(db, p, id);
    if (
      !row ||
      !l ||
      key === null ||
      (key > 0 && l.check_id !== key) ||
      companyVersion(db, l) !== row.version
    )
      throw new HttpError(409, 'The company or evidence changed.');
    const j = JSON.parse(row.undo_json) as Journal;
    const stamp = now();
    if (key > 0)
      db.prepare(
        "UPDATE company_checks SET voided_at=?,void_reason='Data audit undone.' WHERE project_id=? AND lead_id=? AND id=?",
      ).run(stamp, p, id, key);
    // Free the original key for a future suggestion without recording a person's refusal.
    if (j.move)
      db.prepare(
        "UPDATE website_moves SET kept=2,previous='withdrawn:'||? WHERE project_id=? AND lead_id=? AND previous=? AND website=? AND kept=0",
      ).run(key, p, id, l.website, j.move);
    for (const key of j.added)
      db.prepare(
        'UPDATE dna_sources SET superseded_at=? WHERE project_id=? AND lead_id=? AND id=?',
      ).run(stamp, p, id, key);
    for (const key of j.retired)
      if (
        !db
          .prepare(
            'UPDATE dna_sources SET superseded_at=NULL WHERE project_id=? AND lead_id=? AND id=?',
          )
          .run(p, id, key).changes
      )
        throw new HttpError(409, 'A previous page is no longer available.');
    if (j.refreshed || j.added.length)
      for (const item of sightings(db, l)) {
        const old = j.before.find((s) => s.id === item.id);
        if (old)
          db.prepare(
            `UPDATE lead_website_emails SET source_url=?,found_at=?,last_seen_at=?,not_seen_at=?,publication_pending=?
      WHERE project_id=? AND lead_id=? AND id=?`,
          ).run(
            old.source_url,
            old.found_at,
            old.last_seen_at,
            old.not_seen_at,
            old.publication_pending,
            p,
            id,
            item.id,
          );
        else
          db.prepare(
            'UPDATE lead_website_emails SET not_seen_at=?,last_seen_at=NULL WHERE project_id=? AND lead_id=? AND id=?',
          ).run(stamp, p, id, item.id);
      }
    if (j.replaced && j.run) {
      const prior = db
        .prepare(
          `INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,website_issue,provider,model,created_by,created_at)
     SELECT project_id,lead_id,source_ids_json,questions_json,website_issue,provider,model,'Data audit undo',? FROM dna_runs
     WHERE project_id=? AND lead_id=? AND id=?`,
        )
        .run(stamp, p, id, j.run);
      if (!prior.changes) throw new HttpError(409, 'The earlier DNA is unavailable.');
      insertDnaAnswers(db, Number(prior.lastInsertRowid), answersOf(db, { ...l, run: j.run }));
    }
    db.prepare(
      'UPDATE audit_journal SET undone_at=? WHERE project_id=? AND lead_id=? AND check_id=?',
    ).run(stamp, p, id, key);
    db.prepare(
      "UPDATE audit_queue SET state='undone',done_day=NULL,updated_at=? WHERE project_id=? AND lead_id=?",
    ).run(Date.now(), p, id);
  }).immediate();
}
