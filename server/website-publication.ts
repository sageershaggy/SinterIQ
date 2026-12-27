import { gunzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { extractContacts } from '../shared/contact-extract';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import type { DB } from './database';
import { publishedHtml } from './published-html';
import { evidenceText } from './visible-text';

export function archivedEvidence(gzip: Buffer | null) {
  if (!gzip || gzip.length > DNA_MAX_HTML_BYTES) return '';
  try {
    return evidenceText(gunzipSync(gzip, { maxOutputLength: DNA_MAX_HTML_BYTES }).toString('utf8'));
  } catch {
    return '';
  }
}

export const maxActiveAddresses = 200;

// Pass literal text through the HTML extractor without treating angle brackets as tags.
export const plainHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

type Page = {
  id: number;
  website: string;
  country: string;
  url: string;
  fetched_at: string;
  html_gz: Buffer | null;
  plain: string | null;
};

// The worker and small on-demand reads use exactly the same publication rules.
export function publishedAddresses(page: Page, limit = DNA_MAX_HTML_BYTES) {
  let html = '';
  if (page.plain != null) {
    if (Buffer.byteLength(page.plain) > limit) return;
    html = plainHtml(page.plain);
  } else if (page.html_gz) {
    if (page.html_gz.length > limit) return;
    try {
      html = publishedHtml(gunzipSync(page.html_gz, { maxOutputLength: limit }).toString('utf8'));
    } catch {
      // Defer to the worker when the original might exceed the on-demand budget.
      if (limit < DNA_MAX_HTML_BYTES) return;
    }
  }
  return new Set(extractContacts([{ url: page.url, html }], page).emails.map(e => e.value.toLowerCase()));
}

function citation(raw: string) {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    url.hostname = url.hostname.replace(/^www\./, '');
    // The same page over http or https is the same publication.
    return { path: url.host + url.pathname.replace(/\/$/, ''), query: url.search };
  } catch {
    return;
  }
}

// One group of sightings and one original at a time. A restart can repeat an
// unsuccessful search through query variants, but never loses the pending rows.
export function publicationReader(db: DB) {
  const pending = db.prepare(`SELECT id,email,source_url FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND publication_pending=1 ORDER BY source_url,id LIMIT 24`);
  // Walk the live-source index in rowid order, without sorting a company's
  // whole archive or copying its page bodies. Keep only the latest of each query.
  const scanSize = 32;
  const eligible = `s.kind='website' AND (s.http_status IS NULL OR s.http_status BETWEEN 200 AND 299)
      AND l.website_key<>'' AND (imt_website_key(s.url)=l.website_key
        OR (s.accepted_for_host=l.website_key AND s.url=@source
          AND julianday(s.fetched_at) BETWEEN julianday('now')-30 AND julianday('now','+1 second')))`;
  const candidates = db.prepare(`SELECT s.id,s.fetched_at,CASE WHEN ${eligible} THEN s.url END AS url,
      (imt_website_key(@source)=l.website_key AND imt_website_key(s.url)=l.website_key
        AND julianday(s.fetched_at) BETWEEN julianday('now')-30 AND julianday('now','+1 second')) AS current_own
    FROM leads l JOIN dna_sources s
    ON s.project_id=l.project_id AND s.lead_id=l.id
    WHERE l.project_id=@project AND l.id=@lead AND s.superseded_at IS NULL AND s.id>@cursor
    ORDER BY s.id LIMIT ${scanSize}`);
  const appended = db.prepare(`SELECT 1 FROM dna_sources WHERE project_id=? AND lead_id=?
    AND superseded_at IS NULL AND id>? LIMIT 1`);
  const original = db.prepare(`SELECT s.id,l.website,l.country,s.url,s.fetched_at,
      CASE WHEN s.content_type='text/plain' AND octet_length(s.text)<=@max THEN s.text END AS plain,
      CASE WHEN s.content_type IS NOT 'text/plain' AND length(s.html_gz)<=@max THEN s.html_gz END AS html_gz
    FROM leads l JOIN dna_sources s ON s.project_id=l.project_id AND s.lead_id=l.id
    WHERE l.project_id=@project AND l.id=@lead AND s.id=@id
      AND s.superseded_at IS NULL AND ${eligible}`);
  const count = db.prepare(`SELECT count(*) FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL`).pluck();
  const resolve = db.prepare(`UPDATE lead_website_emails SET publication_pending=NULL,
      source_url=coalesce(@url,source_url),last_seen_at=@seen,
      not_seen_at=CASE WHEN @seen IS NULL THEN '' END
    WHERE project_id=@project AND lead_id=@lead AND id=@id AND email=@email
      AND source_url=@source AND publication_pending=1`);

  type Candidate = Pick<Page, 'id' | 'url' | 'fetched_at'> & { current_own: number };
  const byDate = (a: Candidate, b: Candidate) =>
    a.fetched_at.localeCompare(b.fetched_at) || a.id - b.id;
  const latest = new Map<string, Candidate>();
  const alternatives = new Map<string, Candidate>();
  // Retain at most one scan window of alternatives across all chunks.
  const maxAlternatives = scanSize;
  let replacedAt = '';
  let remaining: Candidate[] = [];
  let group = '';
  let cursor = 0;
  let scanned = false;
  const resume = { page: undefined, finish(_emails: Set<string>) {} };
  return (project: number, lead: number) => {
    const rows = pending.all(project, lead) as { id: number; email: string; source_url: string }[];
    if (!rows.length) return;
    const source = rows[0].source_url;
    const targets = rows.filter(row => row.source_url === source);
    const key = JSON.stringify([project, lead, source, targets.map(row => row.id)]);
    if (group !== key) {
      group = key;
      cursor = 0;
      scanned = false;
      latest.clear();
      alternatives.clear();
      replacedAt = '';
      remaining = [];
    }
    const wanted = citation(source);
    if (wanted && !scanned) {
      const chunk = candidates.all({ project, lead, source, cursor }) as (Candidate | {id: number; url: null})[];
      for (const row of chunk) {
        cursor = row.id;
        if (!row.url) continue;
        const saved = citation(row.url);
        if (!saved) continue;
        if (saved.path === wanted.path) {
          if (wanted.query && wanted.query !== saved.query) continue;
          const previous = latest.get(saved.query);
          const newest = previous && byDate(previous, row) > 0 ? previous : row;
          latest.set(saved.query, newest);
          // A replaced query may have withdrawn the address. Require newer
          // evidence before switching to an unrelated path in that case.
          if (previous && newest.fetched_at > replacedAt) replacedAt = newest.fetched_at;
        } else if (!wanted.query && row.current_own) {
          // Legacy sightings retained only the first URL. Keep a bounded
          // shortlist of other recent originals, never a redirect or alias
          // for an explicitly cited query.
          const key = saved.path + saved.query;
          const previous = alternatives.get(key);
          if (!previous || byDate(previous, row) < 0) alternatives.set(key, row);
          if (alternatives.size > maxAlternatives) {
            const [oldest] = [...alternatives].sort((a, b) => byDate(a[1], b[1]));
            alternatives.delete(oldest[0]);
          }
        }
      }
      if (chunk.length === scanSize) return resume;
      // Pop the cited pages first, except that an expired sighting must
      // not prevent a current publication elsewhere from proving the address.
      const cited = [...latest.values()].sort(byDate);
      remaining = [
        ...cited.filter(row => !row.current_own),
        ...[...alternatives.values()].filter(row => row.fetched_at > replacedAt).sort(byDate),
        ...cited.filter(row => row.current_own),
      ];
      latest.clear();
      alternatives.clear();
      scanned = true;
    }
    // A pathname without a query may refer to several pages. Require the
    // address on the individual original and save its exact URL and date.
    const candidate = remaining.at(-1);
    const select = () => candidate && original.get({
      project, lead, source, id: candidate.id, max: DNA_MAX_HTML_BYTES,
    }) as Page | undefined;
    const page = select();
    if (candidate && (page?.url !== candidate.url || page.fetched_at !== candidate.fetched_at)) {
      group = '';
      return resume;
    }
    const apply = db.transaction((emails: Set<string>) => {
      // An ordinary crawl, change of site or erasure can win while the worker
      // reads. Compare the actual original too: the flattened hash can be unchanged.
      if ((wanted && appended.get(project, lead, cursor)) || !isDeepStrictEqual(select(), page))
        return false;
      let free = maxActiveAddresses - Number(count.get(project, lead));
      for (const { id, email } of targets) {
        const found = page && emails.has(email.toLowerCase()) && free > 0;
        if (!found && remaining.length > 1) continue;
        const result = resolve.run({ project, lead, id, email, source,
          url: found ? page.url : null, seen: found ? page.fetched_at : null });
        if (found) free -= result.changes;
      }
      return true;
    });
    return {
      page,
      finish(emails: Set<string>) {
        const applied = apply.immediate(emails);
        if (!applied) group = '';
        else remaining.pop();
      },
    };
  };
}

// Preserve immediate proof for small companies. Large originals and long lists
// stay quarantined for the background worker.
export function verifyWebsiteSightings(db: DB, project: number, lead: number) {
  if (!db.prepare(`SELECT 1 FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND publication_pending=1`).get(project, lead)) return;
  const next = publicationReader(db);
  for (let i = 0; i < 4; i++) {
    const job = next(project, lead);
    if (!job) break;
    const emails = job.page ? publishedAddresses(job.page, 64 * 1024) : new Set<string>();
    if (!emails) break;
    job.finish(emails);
  }
}
