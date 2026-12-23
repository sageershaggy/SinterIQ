import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import type { CompanyBrand, CompanyBrandView } from '../shared/company-brand';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import type { Lead } from '../shared/types';
import { audit, now, websiteKey, type DB } from './database';
import { collectBrand, combineColours, type BrandRequest } from './company-brand';
import { fetchRobotsPolicy } from './dna-sources';
import { publicRequest } from './network';
import { HttpError } from './validation';

const budgetMs = 15_000;

export function installCompanyBrandSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_brands (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    website_key TEXT NOT NULL,
    page_url TEXT NOT NULL,
    logo_png BLOB,
    logo_sha TEXT NOT NULL DEFAULT '',
    logo_url TEXT NOT NULL DEFAULT '',
    logo_width INTEGER NOT NULL DEFAULT 0,
    logo_height INTEGER NOT NULL DEFAULT 0,
    logo_light INTEGER NOT NULL DEFAULT 0,
    logo_colours_json TEXT NOT NULL DEFAULT '[]',
    colours_json TEXT NOT NULL DEFAULT '[]',
    theme TEXT,
    heading_font TEXT NOT NULL DEFAULT '',
    body_font TEXT NOT NULL DEFAULT '',
    removed_logos_json TEXT NOT NULL DEFAULT '[]',
    checked_at TEXT NOT NULL,
    PRIMARY KEY (project_id, lead_id)
  )`);
}

interface BrandRow {
  website_key: string;
  logo_png: Buffer | null;
  logo_sha: string;
  logo_width: number;
  logo_height: number;
  logo_light: number;
  logo_colours_json: string;
  colours_json: string;
  theme: CompanyBrand['theme'];
  heading_font: string;
  body_font: string;
  removed_logos_json: string;
  checked_at: string;
}
type LeadRef = Pick<Lead, 'id' | 'project_id' | 'website'>;

/** Details read from an earlier website do not describe the company any more. */
function brandRow(db: DB, lead: LeadRef) {
  const row = db
    .prepare('SELECT * FROM company_brands WHERE project_id=? AND lead_id=?')
    .get(lead.project_id, lead.id) as BrandRow | undefined;
  return row && row.website_key === websiteKey(lead.website) ? row : undefined;
}

export function companyBrand(db: DB, lead: LeadRef): CompanyBrandView | null {
  const row = brandRow(db, lead);
  if (!row) return null;
  return {
    logo: row.logo_png && {
      width: row.logo_width,
      height: row.logo_height,
      light: Boolean(row.logo_light),
      version: row.logo_sha.slice(0, 12),
    },
    logo_removed: !row.logo_png && row.removed_logos_json !== '[]',
    colours: combineColours(JSON.parse(row.colours_json), JSON.parse(row.logo_colours_json)),
    theme: row.theme,
    fonts: { heading: row.heading_font, body: row.body_font },
    checked_at: row.checked_at,
  };
}

export function companyLogo(db: DB, lead: LeadRef) {
  const row = brandRow(db, lead);
  if (!row?.logo_png) return null;
  return {
    png: row.logo_png,
    sha: row.logo_sha,
    width: row.logo_width,
    height: row.logo_height,
    light: Boolean(row.logo_light),
  };
}

/** An image that shows a logo no longer in use must not be sent. */
function retireImages(db: DB, projectId: number, leadId: number, logo: string) {
  if (logo)
    db.prepare(
      `UPDATE company_images SET superseded_at=? WHERE project_id=? AND lead_id=? AND superseded_at IS NULL AND company_logo=?`,
    ).run(now(), projectId, leadId, logo);
}

/** While companies are merged: keeps the details that fit the surviving website, and every logo people removed. */
export function mergeCompanyBrands(db: DB, projectId: number, keep: number, drop: number, website: string) {
  const find = db.prepare('SELECT * FROM company_brands WHERE project_id=? AND lead_id=?');
  const [kept, dropped] = [keep, drop].map((id) => find.get(projectId, id) as BrandRow | undefined);
  if (kept && dropped) joinBrands(db, projectId, keep, drop, website, kept, dropped);
  const left = (find.get(projectId, keep) ?? find.get(projectId, drop)) as BrandRow | undefined;
  const logo = left?.website_key === websiteKey(website) ? left.logo_sha : '';
  // The images of both companies now belong to one. Only those with its own logo, or none, may be sent.
  db.prepare(
    `UPDATE company_images SET superseded_at=? WHERE project_id=? AND lead_id IN (?,?) AND superseded_at IS NULL
      AND company_logo<>'' AND company_logo<>?`,
  ).run(now(), projectId, keep, drop, logo);
}

function joinBrands(
  db: DB, projectId: number, keep: number, drop: number, website: string, kept: BrandRow, dropped: BrandRow,
) {
  const useDropped = kept.website_key !== websiteKey(website) && dropped.website_key === websiteKey(website);
  const [from, to] = useDropped ? [kept, dropped] : [dropped, kept];
  db.prepare('DELETE FROM company_brands WHERE project_id=? AND lead_id=?').run(projectId, useDropped ? keep : drop);
  const target = useDropped ? drop : keep;
  if (from.website_key !== to.website_key) return;
  const removed = [...new Set([to, from].flatMap((row) => JSON.parse(row.removed_logos_json) as string[]))];
  db.prepare('UPDATE company_brands SET removed_logos_json=? WHERE project_id=? AND lead_id=?').run(
    JSON.stringify(removed), projectId, target,
  );
  if (removed.includes(to.logo_sha)) clearLogo(db, projectId, target);
}

function clearLogo(db: DB, projectId: number, leadId: number) {
  db.prepare(
    `UPDATE company_brands SET logo_png=NULL,logo_sha='',logo_url='',logo_width=0,logo_height=0,logo_light=0,
      logo_colours_json='[]' WHERE project_id=? AND lead_id=?`,
  ).run(projectId, leadId);
}

/** Takes a wrong logo away everywhere, and stops a later check from choosing it again. */
export function removeCompanyLogo(db: DB, lead: Lead, actor: string, version: string) {
  db.transaction(() => {
    const row = brandRow(db, lead);
    if (!row?.logo_png) throw new HttpError(404, 'No logo is saved for this company.');
    if (version !== row.logo_sha.slice(0, 12))
      throw new HttpError(409, 'The logo has changed since you opened this page. Refresh and check it again.');
    const removed = [row.logo_sha, ...(JSON.parse(row.removed_logos_json) as string[])];
    clearLogo(db, lead.project_id, lead.id);
    db.prepare('UPDATE company_brands SET removed_logos_json=? WHERE project_id=? AND lead_id=?').run(
      JSON.stringify(removed), lead.project_id, lead.id,
    );
    retireImages(db, lead.project_id, lead.id, row.logo_sha);
    audit(db, lead.project_id, actor, 'lead.logo_removed', `Removed the logo found for ${lead.name}.`);
  })();
}

/**
 * Public addresses only, within one time budget, and never where robots.txt says no.
 * With `site`, a picture that moved to another website is not followed.
 */
export function guardedBrandRequest(site = ''): BrandRequest {
  const deadline = Date.now() + budgetMs;
  const policies = new Map<string, Promise<(url: string) => boolean>>();
  const own = websiteKey(site);
  const allowed = async (url: URL) => {
    if (own && websiteKey(url.origin) !== own) return false;
    let policy = policies.get(url.origin);
    if (!policy) {
      policy = fetchRobotsPolicy(url.href, undefined, false, publicRequest, deadline);
      policies.set(url.origin, policy);
    }
    return (await policy)(url.href);
  };
  return async (url, kind) => {
    const response = await publicRequest(url, {
      deadline,
      timeout: 6000,
      connectTimeout: 3000,
      maxBytes: kind === 'style' ? 800 * 1024 : 1024 * 1024,
      encoding: 'latin1',
      allowUrl: allowed,
    });
    return response.status === 200 ? Buffer.from(response.text, 'latin1') : null;
  };
}

/** The latest check started for each company. An earlier one that ends late changes nothing. */
const latestCheck = new WeakMap<DB, Map<string, number>>();
let checks = 0;

/** Called when a check begins, before it reads the website, so one that ran out of time cannot overtake its retry. */
export function startBrandCheck(db: DB, projectId: number, leadId: number) {
  const running = latestCheck.get(db) ?? new Map<string, number>();
  latestCheck.set(db, running);
  running.set(projectId + ':' + leadId, ++checks);
  return checks;
}

/** Reads the look of the company's site from its stored home page. Never fails the DNA check. */
export async function refreshCompanyBrand(
  db: DB, projectId: number, leadId: number, request: BrandRequest, check = startBrandCheck(db, projectId, leadId),
) {
  const running = latestCheck.get(db)!;
  const company = projectId + ':' + leadId;
  if (running.get(company) !== check) return;
  try {
    const lead = db
      .prepare('SELECT id,project_id,name,website FROM leads WHERE project_id=? AND id=?')
      .get(projectId, leadId) as LeadRef & { name: string };
    const key = websiteKey(lead?.website ?? '');
    const home = db
      .prepare(
        `SELECT id,url FROM dna_sources WHERE project_id=? AND lead_id=? AND kind='website' AND page_kind='home'
          AND html_gz IS NOT NULL AND superseded_at IS NULL ORDER BY fetched_at DESC,id DESC`,
      )
      .all(projectId, leadId)
      // A stored page of an earlier website says nothing about this one.
      .find((row) => key && websiteKey((row as { url: string }).url) === key) as { id: number; url: string } | undefined;
    if (!home) return;
    const page = db
      .prepare('SELECT html_gz FROM dna_sources WHERE project_id=? AND lead_id=? AND id=?')
      .pluck()
      .get(projectId, leadId, home.id) as Buffer;
    const html = zlib.gunzipSync(page, { maxOutputLength: DNA_MAX_HTML_BYTES }).toString('utf8');
    const before = brandRow(db, lead);
    const removed = new Set(JSON.parse(before?.removed_logos_json ?? '[]') as string[]);
    const sha = (png: Buffer) => createHash('sha256').update(png).digest('hex');
    const found = await collectBrand(html, home.url, request, {
      company: lead.name,
      accept: (png) => !removed.has(sha(png)),
    });
    db.transaction(() => {
      const current = db
        .prepare('SELECT id,project_id,website FROM leads WHERE project_id=? AND id=?')
        .get(projectId, leadId) as LeadRef | undefined;
      if (!current || websiteKey(current.website) !== key) return;
      if (running.get(company) !== check) return;
      const latest = brandRow(db, current);
      const { logo, theme, fonts } = found.brand;
      const id = found.logo_png ? sha(found.logo_png) : '';
      const wasRemoved = (JSON.parse(latest?.removed_logos_json ?? '[]') as string[]).includes(id);
      db.prepare(
        `INSERT INTO company_brands(project_id,lead_id,website_key,page_url,colours_json,theme,heading_font,body_font,checked_at)
         VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,lead_id) DO UPDATE SET
          website_key=excluded.website_key,page_url=excluded.page_url,colours_json=excluded.colours_json,
          theme=excluded.theme,heading_font=excluded.heading_font,body_font=excluded.body_font,checked_at=excluded.checked_at`,
      ).run(
        projectId, leadId, key, home.url, JSON.stringify(found.style_colours), theme, fonts.heading, fonts.body, now(),
      );
      // A failed download must not lose a logo of the same site. A new site always starts clean.
      if (latest && (!logo || wasRemoved)) return;
      const previous = db
        .prepare('SELECT logo_sha FROM company_brands WHERE project_id=? AND lead_id=?')
        .pluck()
        .get(projectId, leadId) as string;
      if (previous !== id) retireImages(db, projectId, leadId, previous);
      db.prepare(
        `UPDATE company_brands SET logo_png=?,logo_sha=?,logo_url=?,logo_width=?,logo_height=?,logo_light=?,
          logo_colours_json=?,removed_logos_json=? WHERE project_id=? AND lead_id=?`,
      ).run(
        found.logo_png, id, logo?.source_url ?? '', logo?.width ?? 0, logo?.height ?? 0, logo?.light ? 1 : 0,
        JSON.stringify(found.logo_colours), latest?.removed_logos_json ?? '[]', projectId, leadId,
      );
    })();
  } catch (error) {
    console.error('[company-brand] Could not read brand details:', error instanceof Error ? error.message : 'error');
  } finally {
    if (running.get(company) === check) running.delete(company);
  }
}
