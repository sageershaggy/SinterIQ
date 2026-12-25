import { siteDomain } from '../shared/contact-check';
import { countryCallingCode, extractContacts } from '../shared/contact-extract';
import type { Lead } from '../shared/types';
import { saveSiteCompanyEmail } from './contact-owner';
import type { DB } from './database';
import { safePage } from './enrich';
import { recordFieldChanges } from './field-history';
import { leadSchema } from './validation';
import { websitePages } from './website-emails';

/**
 * Fills a company's blank phone, LinkedIn page, address and email from its own website. No AI.
 * It only fills blanks: replacing a saved value is a person's decision, because a site that
 * states another one may just as well be another company's.
 */
type SitePage = { url: string; html: string };
type SiteField = 'company_phone' | 'company_linkedin' | 'address';
type SiteDetails = Partial<Record<SiteField, { value: string; page: string }>>;

const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", nbsp: ' ' };
const plain = (value: string) =>
  value
    .slice(0, 1000)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&#(\d{1,6});/g, (_, code) => (+code > 31 ? String.fromCodePoint(+code) : ' '))
    .replace(/&([a-z]+);/gi, (all, name) => entities[name.toLowerCase()] ?? all)
    .replace(/\s+/g, ' ')
    .trim();
const key = (value: string) =>
  value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
// Length stays the same, unlike toLowerCase, so positions fit the page itself.
const asciiLower = (html: string) => html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/** The page without what a visitor never sees. One pass, whatever the page holds. */
function withoutComments(html: string) {
  const out: string[] = [];
  let from = 0;
  for (let at = html.indexOf('<!--'); at >= 0; at = html.indexOf('<!--', from)) {
    out.push(html.slice(from, at));
    const end = html.indexOf('-->', at + 4);
    if (end < 0) return out.join(' ');
    from = end + 3;
  }
  return out.join(' ') + html.slice(from);
}

/** The addresses behind a page's real links, read attribute by attribute. */
function links(html: string): string[] {
  const found: string[] = [];
  const attribute = /\s*([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/y;
  for (const { index } of html.matchAll(/<a\s/gi)) {
    const tag = html.slice(index + 2, index + 3000);
    attribute.lastIndex = 0;
    for (let count = 0; count < 40; count++) {
      const one = attribute.exec(tag);
      if (!one) break;
      if (one[1].toLowerCase() !== 'href') continue;
      found.push((one[2] ?? one[3] ?? one[4] ?? '').trim());
      break;
    }
  }
  return found;
}

const organisation =
  /(?:Organization|Corporation|Business|Company|Hotel|Store|School|University|Clinic|Hospital|Restaurant|Agency)$/;
type Declared = { name?: unknown; address?: unknown; url?: unknown; '@id'?: unknown };

/** The organisations a page declares in its structured data. */
function declared(html: string): Declared[] {
  const found: Declared[] = [];
  const walk = (item: unknown, depth: number) => {
    if (!item || typeof item !== 'object' || depth > 6 || found.length > 20) return;
    if (Array.isArray(item)) return item.slice(0, 100).forEach((one) => walk(one, depth + 1));
    const node = item as Record<string, unknown>;
    const types = [node['@type']].flat().slice(0, 10);
    if (types.some((type) => typeof type === 'string' && type.length < 60 && organisation.test(type)))
      found.push(node);
    else if (Array.isArray(node['@graph'])) walk(node['@graph'], depth + 1);
  };
  const lower = asciiLower(html);
  for (let at = lower.indexOf('<script'); at >= 0; ) {
    const open = lower.indexOf('>', at);
    const end = open < 0 ? -1 : lower.indexOf('</script', open);
    if (end < 0) break;
    if (lower.slice(at, Math.min(open, at + 600)).includes('application/ld+json'))
      try {
        walk(JSON.parse(html.slice(open + 1, end)), 0);
      } catch {
        // Many sites publish broken data. It says nothing then.
      }
    at = lower.indexOf('<script', end);
  }
  return found;
}

/** The company's own entry, not a partner's or a customer's the page describes as well. */
function isOwn(item: Declared, lead: Pick<Lead, 'name' | 'website'>) {
  const link = [item.url, item['@id']].find(
    (url) => typeof url === 'string' && /^https?:/i.test(url),
  );
  if (link) return siteDomain(String(link)) === siteDomain(lead.website);
  return typeof item.name === 'string' && !!key(lead.name) && key(plain(item.name)) === key(lead.name);
}

function declaredAddress(address: unknown): string {
  const one = [address].flat()[0];
  if (!one || typeof one !== 'object') return '';
  const part = one as Record<string, unknown>;
  const country = part.addressCountry;
  const parts = [
    part.streetAddress,
    part.addressLocality,
    part.addressRegion,
    part.postalCode,
    country && typeof country === 'object' ? (country as { name?: unknown }).name : country,
  ].map((value) =>
    typeof value === 'string' || typeof value === 'number' ? plain(String(value)) : '',
  );
  if (!parts[0] || !parts[1]) return '';
  return parts.filter((value, i) => value && parts.indexOf(value) === i).join(', ');
}

// Canada and the Caribbean share +1 with the United States.
const areas = (list: string) => new Set(list.split(' '));
const canadian = areas(
  '204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 460 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942',
);
const elsewhere = areas(
  '242 246 264 268 284 340 345 441 473 649 658 664 670 671 684 721 758 767 784 787 800 809 829 833 844 849 855 866 868 869 876 877 888 900 939',
);

/** A number of the company's own country: a site also shows its support line or an agency abroad. */
function ofCountry(phone: string, country: string) {
  const code = countryCallingCode(country);
  if (!code) return false;
  let digits = phone.replace(/\(0\)/, '').replace(/\D/g, '');
  const international = phone.trim().startsWith('+') || digits.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (international && !digits.startsWith(code)) return false;
  if (code === '1') {
    const area = /^1?([2-9]\d{2})[2-9]\d{6}$/.exec(digits)?.[1];
    if (!area || elsewhere.has(area)) return false;
    return canadian.has(area) === /^ca(?:nada)?$/i.test(country.trim());
  }
  return international || digits.startsWith('0');
}

/** "acme-widgets-ltd" for Acme Widgets or acmewidgets.com, not a supplier's page. */
function namesCompany(profile: string, lead: Pick<Lead, 'name' | 'website'>) {
  const slug = key(decodeSafe(profile.split('/company/')[1] ?? ''));
  const site = key(siteDomain(lead.website).split('.')[0]);
  const name = key(lead.name);
  return [site, name].some(
    (own) => own.length >= 4 && slug.length >= 4 && (slug.startsWith(own) || own.startsWith(slug)),
  );
}
function decodeSafe(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function siteDetails(
  pages: SitePage[],
  lead: Pick<Lead, 'name' | 'website' | 'country'>,
): SiteDetails {
  const site = siteDomain(lead.website);
  const own = site ? pages.filter((page) => siteDomain(page.url) === site) : [];
  if (!own.length) return {};
  const visible = own.map(({ url, html }) => ({ url, html: withoutComments(html) }));
  // Only what a visitor can press. Text and other attributes may name a supplier or a customer.
  const { phones, linkedin } = extractContacts(
    visible.map(({ url, html }) => ({
      url,
      html: links(html)
        .filter((link) => link.length < 500 && /^(?:tel:|(?:https?:)?\/\/[^/]*linkedin\.)/i.test(link))
        .map((link) => `<a href="${link.replace(/"/g, '')}">x</a>`)
        .join('\n'),
    })),
    lead,
  );
  const details: SiteDetails = {};
  const phone = phones.find((item) => ofCountry(item.value, lead.country));
  if (phone) details.company_phone = { value: phone.value, page: phone.page };
  const profile = linkedin.find((item) => namesCompany(item.value, lead));
  if (profile) details.company_linkedin = { value: profile.value, page: profile.page };
  for (const { url, html } of visible) {
    const address = declared(html)
      .filter((item) => isOwn(item, lead))
      .map((item) => declaredAddress(item.address))
      .find((value) => value.length >= 12 && value.length <= 300);
    if (!address) continue;
    details.address = { value: address, page: new URL(url).pathname };
    break;
  }
  return details;
}

/**
 * Fills the blanks. Never one a person emptied, and none once the contacts were erased. The
 * revision stays: the checked facts stand.
 */
export function saveSiteDetails(db: DB, projectId: number, leadId: number, pages: SitePage[]) {
  const read = () =>
    db
      .prepare('SELECT * FROM leads WHERE project_id=? AND id=? AND archived_at IS NULL')
      .get(projectId, leadId) as (Lead & { contacts_erased_at: string | null }) | undefined;
  const before = read();
  if (!before || before.contacts_erased_at) return [];
  const found = siteDetails(pages, before);
  return db
    .transaction(() => {
      const lead = read();
      if (!lead || lead.contacts_erased_at || lead.website !== before.website) return [];
      const typed = db
        .prepare(
          "SELECT DISTINCT field FROM lead_field_history WHERE project_id=? AND lead_id=? AND origin='person'",
        )
        .pluck()
        .all(projectId, leadId) as string[];
      const saved: string[] = [];
      for (const field of ['company_phone', 'company_linkedin', 'address'] as const) {
        const item = found[field];
        if (!item || lead[field]?.trim() || typed.includes(field)) continue;
        const { data: value } = leadSchema.shape[field].safeParse(item.value);
        if (!value) continue;
        db.prepare(`UPDATE leads SET ${field}=? WHERE project_id=? AND id=?`).run(
          value,
          projectId,
          leadId,
        );
        recordFieldChanges(db, {
          projectId,
          leadId,
          before: { [field]: '' },
          after: { [field]: value },
          origin: 'website',
          actor: 'IMT',
          sourceUrl: safePage(item.page),
        });
        saved.push(field);
      }
      if (saveSiteCompanyEmail(db, projectId, leadId, [])) saved.push('company_email');
      return saved;
    })
    .immediate();
}

/** The same from the pages IMT keeps of this company. */
export const saveStoredSiteDetails = (db: DB, projectId: number, leadId: number) =>
  saveSiteDetails(db, projectId, leadId, websitePages(db, projectId, leadId));
