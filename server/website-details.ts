import { siteDomain } from '../shared/contact-check';
import { countryCallingCode, extractContacts, stripIgnoredBlocks } from '../shared/contact-extract';
import type { Lead } from '../shared/types';
import { saveSiteCompanyEmail } from './contact-owner';
import { nameKey, type DB } from './database';
import { recordFieldChanges, researchMayReplace } from './field-history';
import { leadSchema } from './validation';
import { websitePages } from './website-emails';

/**
 * What a company's own website says about the company itself. No AI. The website is the source of
 * truth over an imported list, so each value here has to be the company's beyond doubt: a number
 * people can press, the one LinkedIn page the site links to, an address or a name it declares.
 */
export type SitePage = { url: string; html: string };
export type SiteDetails = Partial<
  Record<'name' | 'company_phone' | 'company_linkedin' | 'address', { value: string; page: string }>
>;

const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', ndash: '–', mdash: '—' };
const plain = (value: string) =>
  value
    .slice(0, 2000)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&#(x?)([0-9a-f]+);/gi, (all, hex, code) => {
      const point = parseInt(code, hex ? 16 : 10);
      return point > 31 && point < 0x110000 ? String.fromCodePoint(point) : ' ';
    })
    .replace(/&([a-z]+);/gi, (all, name) => entities[name.toLowerCase()] ?? all)
    .replace(/\s+/g, ' ')
    .trim();
const words = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const joined = (value: string) => words(value).join('');

const organisation =
  /(?:Organization|Corporation|Business|Company|Hotel|Store|School|University|Clinic|Hospital|Restaurant|Agency|Bank\w*)$/;
type Declared = { name?: unknown; address?: unknown; url?: unknown; '@id'?: unknown };

/** The organisations a page declares in its structured data, the outermost first. */
function declared(html: string): Declared[] {
  const found: Declared[] = [];
  const walk = (item: unknown, depth: number) => {
    if (!item || typeof item !== 'object' || depth > 6 || found.length > 20) return;
    if (Array.isArray(item)) return item.slice(0, 100).forEach((one) => walk(one, depth + 1));
    const node = item as Record<string, unknown>;
    if (
      [node['@type']]
        .flat()
        .some((type) => typeof type === 'string' && type.length <= 60 && organisation.test(type))
    )
      found.push(node);
    else if (Array.isArray(node['@graph'])) walk(node['@graph'], depth + 1);
  };
  // One pass from tag to tag, so no page can make this slow.
  const lower = html.toLowerCase();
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

function declaredAddress(address: unknown): string {
  const one = [address].flat()[0];
  if (typeof one === 'string') return plain(one);
  if (!one || typeof one !== 'object') return '';
  const part = one as Record<string, unknown>;
  const country = part.addressCountry;
  const parts = [
    part.streetAddress,
    part.addressLocality,
    part.addressRegion,
    part.postalCode,
    country && typeof country === 'object' ? (country as { name?: unknown }).name : country,
  ].map((value) => (typeof value === 'string' || typeof value === 'number' ? plain(String(value)) : ''));
  if (!parts[0] || !parts[1]) return '';
  return parts.filter((value, i) => value && parts.indexOf(value) === i).join(', ');
}

const filler = new Set(
  'the and for of de la el al group company co corp corporation inc ltd limited llc plc gmbh ag sa spa srl bv nv pty pte pvt private holding holdings international global services service solutions'.split(' '),
);
const unsafe =
  /casino|\bslots?\b|betting|\bbet\b|poker|gacor|togel|escort|porn|domain (?:is )?for sale|parked|coming soon|under construction|account suspended|just a moment|access denied|not found/i;

/** "UNIRI" for "University in Rijeka": every letter comes from the longer name, in its order. */
function shortFor(word: string, longer: string) {
  let at = -1;
  return word.length >= 3 && [...word].every((letter) => (at = longer.indexOf(letter, at + 1)) >= 0);
}

/**
 * The company's new name after a rename, or ''. Most sites that write another name than the list
 * only shorten it, drop "Ltd" or state a slogan, and that is no rename. It is one only when the
 * home page declares a name with nothing in common with the saved one, its title and its web
 * address carry that name too, and the page no longer presents itself under the old one.
 */
export function siteRename(pages: SitePage[], lead: Pick<Lead, 'name' | 'website'>): string {
  const home = pages.find((page) => new URL(page.url).pathname.replace(/\/+$/, '') === '') ?? null;
  if (!home) return '';
  const lower = home.html.toLowerCase();
  const start = lower.indexOf('>', lower.indexOf('<title'));
  const end = lower.indexOf('</title', start);
  const title =
    lower.includes('<title') && start >= 0 && end > start
      ? plain(home.html.slice(start + 1, Math.min(end, start + 500)))
      : '';
  const label = siteDomain(home.url).split('.')[0].replace(/[^a-z0-9]/g, '');
  if (!title || unsafe.test(title)) return '';
  const old = words(lead.name).filter((word) => !filler.has(word));
  if (!old.length) return '';
  const names = declared(home.html).map((item) => (typeof item.name === 'string' ? plain(item.name) : ''));
  for (const [tag] of home.html.matchAll(/<meta\b[^>]{1,600}>/gi))
    if (/\bproperty\s*=\s*["']og:site_name["']/i.test(tag))
      names.push(plain(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).join('') ?? ''));
  // How the page presents itself. "Formerly Old Name" further down is no reason to keep that.
  const presents = joined(
    [title, ...names, ...[...home.html.matchAll(/(?:©|&copy;|&#169;)[^<]{0,120}/gi)].map(([line]) => plain(line))].join(' '),
  );
  const found = names.find((name) => {
    const all = words(name);
    const own = all.filter((word) => !filler.has(word));
    const key = joined(name);
    const initials = (list: string[]) => list.map((word) => word[0]).join('');
    return (
      name.length <= 60 &&
      own.length > 0 &&
      own.join('').length >= 4 &&
      // A phone number in a name would outlive the erasure of the company's contacts.
      name.replace(/\D/g, '').length < 5 &&
      /^\p{Lu}[\p{Script=Latin}\p{N}\p{M}\s&'’.,()+-]*[\p{L}\p{N}.)]$/u.test(name) &&
      !/\s[-–—]\s|\w\.[a-z]{2,4}$/.test(name) &&
      joined(title).includes(key) &&
      label.length >= 4 &&
      (key.includes(label) || label.includes(own.join('')) || label.includes(key)) &&
      !own.some((word) => old.some((was) => word.includes(was) || was.includes(word))) &&
      !joined(lead.name).includes(own.join('')) &&
      !own.some((word) => shortFor(word, joined(lead.name))) &&
      !old.some((word) => shortFor(word, key)) &&
      initials(all) !== old.join('')
    );
  });
  return !found || presents.includes(old.join('')) || label.includes(old.join('')) ? '' : found;
}

const canadian = new Set(
  '204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 460 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942'.split(' '),
);

/** A number of the company's own country: a site also shows its support line or its agency abroad. */
function ofCountry(phone: string, country: string) {
  const code = countryCallingCode(country);
  if (!code) return false;
  const digits = phone.replace(/\(0\)/, '').replace(/\D/g, '');
  if (code === '1') {
    const area = /^1?([2-9]\d{2})\d{7}$/.exec(digits)?.[1];
    if (!area || /^8(?:00|33|44|55|66|77|88)$/.test(area)) return false;
    return canadian.has(area) === /^ca(?:nada)?$/i.test(country.trim());
  }
  if (phone.trim().startsWith('+')) return digits.startsWith(code);
  if (digits.startsWith('00')) return digits.startsWith('00' + code);
  return digits.startsWith('0') || (digits.startsWith(code) && digits.length >= code.length + 8);
}

const linksOnly = (pages: SitePage[]): SitePage[] =>
  pages.map(({ url, html }) => ({
    url,
    html: [...stripIgnoredBlocks(html).matchAll(/<a\s([^<>]*)>/gi)]
      .map(([, inside]) => /(?:^|\s)href\s*=\s*("[^"]*"|'[^']*')/i.exec(inside)?.[1])
      .filter((href) => href && /^.(?:tel:|https?:\/\/[^/]*linkedin\.)/i.test(href))
      .map((href) => `<a href=${href}>x</a>`)
      .join('\n'),
  }));

/** The company's own entry, not a partner's or a customer's that the page describes as well. */
function isOwn(item: Declared, lead: Pick<Lead, 'name' | 'website'>) {
  const site = siteDomain(lead.website);
  const link = [item.url, item['@id']].find((url) => typeof url === 'string' && /^https?:/i.test(url));
  if (link) return siteDomain(String(link)) === site;
  if (typeof item.name !== 'string') return false;
  const name = joined(plain(item.name));
  const label = site.split('.')[0].replace(/[^a-z0-9]/g, '');
  return name.length >= 4 && (joined(lead.name).includes(name) || name.includes(joined(lead.name)) || name.includes(label));
}

export function siteDetails(
  pages: SitePage[],
  lead: Pick<Lead, 'name' | 'website' | 'country'>,
): SiteDetails {
  const site = siteDomain(lead.website);
  const own = site ? pages.filter((page) => siteDomain(page.url) === site) : [];
  if (!own.length) return {};
  const details: SiteDetails = {};
  // Only what a visitor can press. Text and other attributes may name a supplier or a customer.
  const { phones, linkedin } = extractContacts(linksOnly(own), lead);
  const phone = phones.find(
    (item) => item.how === 'tel link' && ofCountry(item.value, lead.country),
  );
  if (phone) details.company_phone = { value: phone.value, page: phone.page };
  const companies = linkedin.filter((item) => /\/(?:company|school|showcase)\//i.test(item.value));
  if (companies.length === 1)
    details.company_linkedin = { value: companies[0].value, page: companies[0].page };
  for (const page of own) {
    const address = declared(page.html)
      .filter((item) => isOwn(item, lead))
      .map((item) => declaredAddress(item.address))
      .find((value) => value.length >= 12 && value.length <= 300);
    if (address) {
      details.address = { value: address, page: new URL(page.url).pathname };
      break;
    }
  }
  const name = siteRename(own, lead);
  if (name) details.name = { value: name, page: '/' };
  return details;
}

const digits = (value: string) => value.replace(/\D/g, '');
const profile = (url: string) =>
  url.toLowerCase().replace(/^.*?linkedin\.com|[?#].*$|\/+$/g, '');

/**
 * Brings the record in line with the company's own website: fills blanks, and replaces what came
 * from a list when the website says otherwise. Never what a person typed, and nothing about
 * contacts once they were erased. The revision stays: the checked facts stand.
 */
export function saveSiteDetails(db: DB, projectId: number, leadId: number, pages: SitePage[]) {
  const phones = new Set(
    extractContacts(linksOnly(pages), { website: '', country: '' }).phones.map(({ value }) =>
      digits(value).slice(-7),
    ),
  );
  const read = () =>
    db
      .prepare('SELECT * FROM leads WHERE project_id=? AND id=? AND archived_at IS NULL')
      .get(projectId, leadId) as (Lead & { contacts_erased_at: string | null }) | undefined;
  const before = read();
  if (!before) return [];
  const found = siteDetails(pages, before);
  return db.transaction(() => {
    const lead = read();
    if (!lead || lead.website !== before.website) return [];
    const saved: string[] = [];
    const origins = db
      .prepare('SELECT DISTINCT field,origin FROM lead_field_history WHERE project_id=? AND lead_id=?')
      .all(projectId, leadId) as Array<{ field: string; origin: string }>;
    // Ever typed by a person: a merge may have put another record's history after it.
    const typed = new Set(origins.filter((row) => row.origin === 'person').map((row) => row.field));
    const listed = origins.some((row) => row.origin === 'import');
    for (const field of ['name', 'company_phone', 'company_linkedin', 'address'] as const) {
      const item = found[field];
      const parsed = item && leadSchema.shape[field].safeParse(item.value);
      if (!item || !parsed?.success || !parsed.data) continue;
      const value = parsed.data;
      const current = lead[field]?.trim() ?? '';
      if (field !== 'name' && lead.contacts_erased_at) continue;
      if (value === current || !researchMayReplace(db, projectId, leadId, field, current)) continue;
      if (typed.has(field)) continue;
      // Whoever adds a company by hand names it, and IMT keeps no note of who typed a name.
      if (field === 'name' && (typed.size || !listed)) continue;
      if (current && field === 'address') continue;
      // The website still shows the saved number, or the saved page is the wider one of the two.
      if (current && field === 'company_phone' && phones.has(digits(current).slice(-7))) continue;
      if (current && field === 'company_linkedin' && profile(value).startsWith(profile(current)))
        continue;
      // Another record already has this name: a person decides which of the two to keep.
      if (
        field === 'name' &&
        db
          .prepare('SELECT 1 FROM leads WHERE project_id=? AND name_key=? AND id<>? LIMIT 1')
          .get(projectId, nameKey(value), leadId)
      )
        continue;
      if (field === 'name')
        db.prepare('UPDATE leads SET name=?,name_key=? WHERE project_id=? AND id=?').run(
          value,
          nameKey(value),
          projectId,
          leadId,
        );
      else
        db.prepare(`UPDATE leads SET ${field}=? WHERE project_id=? AND id=?`).run(value, projectId, leadId);
      recordFieldChanges(db, {
        projectId,
        leadId,
        before: { [field]: current },
        after: { [field]: value },
        origin: 'website',
        actor: 'IMT',
        // A page address can itself hold an email or a number.
        sourceUrl: /@|%40|\d{5}/.test(item.page) ? '/' : item.page,
      });
      saved.push(field);
    }
    if (saveSiteCompanyEmail(db, projectId, leadId, [])) saved.push('company_email');
    return saved;
  }).immediate();
}

/** The same from the pages IMT keeps of this company. */
export const saveStoredSiteDetails = (db: DB, projectId: number, leadId: number) =>
  saveSiteDetails(db, projectId, leadId, websitePages(db, projectId, leadId));
