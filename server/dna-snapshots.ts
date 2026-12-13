import crypto from 'node:crypto';
import { now as wallNow, type DB } from './database';
import type { CrawledPage } from './crawl';
import { DNA_REFRESH_ASSUMPTIONS } from '../shared/dna-refresh';

const BOILERPLATE_PATTERN =
  /\b(copyright|cookies?|privacy\s+policy|privacy\s+notice|all\s+rights\s+reserved|subscribe|newsletter|terms\s+of\s+(?:use|service))\b|©/i;

export interface SentenceEntry {
  text: string;
  hash: string;
}

export function normalizePageText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function hashSentence(sentence: string): string {
  const normalized = normalizePageText(sentence);
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function contentHashOf(text: string): string {
  return crypto.createHash('sha256').update(normalizePageText(text)).digest('hex');
}

export function isBoilerplateSentence(sentence: string): boolean {
  return BOILERPLATE_PATTERN.test(sentence);
}

/**
 * Splits page text into clean sentences of 25-400 characters, drops boilerplate,
 * hashes each with a 16-hex SHA-256 prefix, and caps at 400 unique entries per page.
 */
export function extractSentenceEntries(text: string): SentenceEntry[] {
  const rawPieces = text.split(/(?<=[.!?])\s+|\r?\n+/);
  const seen = new Set<string>();
  const entries: SentenceEntry[] = [];
  for (const raw of rawPieces) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (
      clean.length < DNA_REFRESH_ASSUMPTIONS.minSentenceChars ||
      clean.length > DNA_REFRESH_ASSUMPTIONS.maxSentenceChars
    ) {
      continue;
    }
    if (isBoilerplateSentence(clean)) continue;
    const h = hashSentence(clean);
    if (seen.has(h)) continue;
    seen.add(h);
    entries.push({ text: clean, hash: h });
    if (entries.length >= DNA_REFRESH_ASSUMPTIONS.maxSentenceHashesPerPage) break;
  }
  return entries;
}

export function extractSentences(text: string): string[] {
  return extractSentenceEntries(text).map((e) => e.text);
}

export function upsertSnapshots(
  db: DB,
  projectId: number,
  leadId: number,
  pages: CrawledPage[],
  fetchedAt: string,
): void {
  const stmt = db.prepare(
    `INSERT INTO company_page_snapshots
       (project_id, lead_id, url, category, sentence_hashes, content_hash, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, lead_id, url) DO UPDATE SET
       category = excluded.category,
       sentence_hashes = excluded.sentence_hashes,
       content_hash = excluded.content_hash,
       fetched_at = excluded.fetched_at`,
  );
  for (const { page, category } of pages) {
    const entries = extractSentenceEntries(page.content);
    const hashes = entries.map((e) => e.hash);
    stmt.run(
      projectId,
      leadId,
      page.url,
      category,
      JSON.stringify(hashes),
      contentHashOf(page.content),
      fetchedAt,
    );
  }
}

/**
 * Stores sentence-hash snapshots for pages read during qualification, ordinary DNA reads,
 * or scheduled refresh. Never stores raw page text.
 */
export function saveSnapshot(
  db: DB,
  projectId: number,
  leadId: number,
  pages: CrawledPage[],
  fetchedAt = wallNow(),
): void {
  if (!pages.length) return;
  db.transaction(() => {
    upsertSnapshots(db, projectId, leadId, pages, fetchedAt);
  })();
}
