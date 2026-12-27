import { gunzipSync } from 'node:zlib';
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

export function archivedPublished(gzip: Buffer | null) {
  if (!gzip || gzip.length > DNA_MAX_HTML_BYTES) return '';
  try {
    return publishedHtml(gunzipSync(gzip, { maxOutputLength: DNA_MAX_HTML_BYTES }).toString('utf8'));
  } catch {
    return '';
  }
}

// Pass literal text through the HTML extractor without treating angle brackets as tags.
export const plainHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// The migration has already withdrawn these rows. Check only the cited pages,
// once per company, either on demand or from the confirmed-address queue.
export function verifyWebsiteSightings(db: DB, project: number, lead: number) {
  const pending = db.prepare(`SELECT email,source_url FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND publication_pending=1 ORDER BY source_url`);
  if (!pending.get(project, lead)) return;
  db.transaction(() => {
    const rows = pending.all(project, lead) as { email: string; source_url: string }[];
    const original = db.prepare(`SELECT l.website,l.country,s.fetched_at,s.html_gz,
        CASE WHEN s.content_type='text/plain' THEN s.text END AS plain
      FROM leads l JOIN dna_sources s ON s.project_id=l.project_id AND s.lead_id=l.id
      WHERE l.project_id=? AND l.id=? AND s.kind='website' AND s.superseded_at IS NULL
        AND (s.http_status IS NULL OR s.http_status BETWEEN 200 AND 299)
        AND replace(s.url,'://www.', '://')=replace(?,'://www.', '://')
      ORDER BY s.fetched_at DESC,s.id DESC LIMIT 1`);
    const resolve = db.prepare(`UPDATE lead_website_emails SET publication_pending=NULL,
      last_seen_at=coalesce(@seen,last_seen_at),
      not_seen_at=CASE WHEN @seen IS NULL THEN not_seen_at END
      WHERE project_id=@project AND lead_id=@lead AND email=@email AND publication_pending=1`);
    let previous: string | undefined;
    const seen = new Map<string, string>();
    for (const { email, source_url } of rows) {
      if (source_url !== previous) {
        previous = source_url;
        seen.clear();
        const page = original.get(project, lead, source_url) as {
          website: string; country: string; fetched_at: string; html_gz: Buffer | null; plain: string | null;
        } | undefined;
        if (page) {
          // The same reading as a fresh website read: visible text, real email links and
          // decoded Cloudflare addresses count; hidden parts and code do not.
          const html = page.plain != null ? plainHtml(page.plain) : archivedPublished(page.html_gz);
          for (const item of extractContacts([{ url: source_url, html }], page).emails)
            seen.set(item.value.toLowerCase(), page.fetched_at);
        }
      }
      resolve.run({ project, lead, email, seen: seen.get(email.toLowerCase()) ?? null });
    }
  }).immediate();
}
