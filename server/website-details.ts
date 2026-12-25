import { siteDomain } from '../shared/contact-check';
import {
  countryCallingCode,
  decodeHtmlEntities,
  extractContacts,
  withoutComments,
} from '../shared/contact-extract';
import type { Lead } from '../shared/types';
import { saveSiteCompanyEmail } from './contact-owner';
import { now, type DB } from './database';
import { safePage } from './enrich';
import { currentOrigin, recordFieldChanges } from './field-history';
import { leadSchema } from './validation';
import { resolveContactSearch } from './contact-resolution';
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
/** A page's real links and its structured data. One pass that knows quotes, scripts and comments. */
function readPage(html: string) {
  const links = new Set<string>();
  const data: string[] = [];
  const attribute = /\s*([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?|\s*\//y;
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at)) {
    const name = /^[a-z][^\s/>]*/i.exec(html.slice(at + 1, at + 40))?.[0].toLowerCase();
    if (!name) {
      at++;
      continue;
    }
    attribute.lastIndex = at + 1 + name.length;
    const found: Record<string, string> = {};
    let end = attribute.lastIndex;
    for (let one = attribute.exec(html); one; one = attribute.exec(html)) {
      end = attribute.lastIndex;
      const field = one[1]?.toLowerCase();
      if (field === 'href' || field === 'type') found[field] ??= (one[2] ?? one[3] ?? one[4] ?? '').trim();
    }
    if (name === 'a' && found.href) links.add(decodeHtmlEntities(found.href).trim());
    at = end;
    if (!/^(?:script|style|textarea|template|noscript|title)$/.test(name)) continue;
    // What these hold is not a link on the page. Only a template can hold another of its kind.
    const edge = new RegExp(name === 'template' ? '<(/?)template\\b' : '<(/)' + name, 'gi');
    edge.lastIndex = end;
    let depth = 1;
    let closed: RegExpExecArray | null = null;
    while (depth && (closed = edge.exec(html))) depth += closed[1] ? -1 : 1;
    if (!closed) break;
    if (name === 'script' && /^application\/ld\+json/i.test(found.type ?? ''))
      data.push(html.slice(html.indexOf('>', end) + 1, closed.index));
    at = closed.index + 2;
  }
  return { links: [...links], data };
}

const organisation =
  /(?:Organization|Corporation|Business|Company|Hotel|Store|School|University|Clinic|Hospital|Restaurant|Agency)$/;
type Declared = { name?: unknown; address?: unknown; url?: unknown };

/** The organisations a page declares in its structured data. */
function declared(data: string[]): Declared[] {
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
  for (const json of data)
    try {
      walk(JSON.parse(json), 0);
    } catch {
      // Many sites publish broken data. It says nothing then.
    }
  return found;
}

const builders = /^(?:odoo|wixsite|wordpress|blogspot|myshopify|weebly|squarespace|webflow|github|business)$/;

/** "brightwatertools" for shop.brightwater-tools.co.uk, and "pine" for pine.engineering. */
function siteLabel(website: string) {
  const labels = siteDomain(website)
    .split('.')
    .slice(0, -1)
    .filter((label) => label.length >= 4 && !builders.test(label));
  return key(labels.at(-1) ?? '');
}

/** The company's own entry, not a partner's or a customer's the page describes as well. */
function isOwn(item: Declared, lead: Pick<Lead, 'name' | 'website'>) {
  // Its home page, because a site describes its partners on pages of its own.
  const own = [key(lead.name), siteLabel(lead.website)].filter((one) => one.length >= 4);
  const name = typeof item.name === 'string' ? key(plain(item.name)) : '';
  if (name && !own.some((one) => name.includes(one) || (name.length >= 4 && one.includes(name))))
    return false;
  const { url } = item;
  if (typeof url === 'string' && /^https?:/i.test(url))
    return siteDomain(url) === siteDomain(lead.website) && /^https?:\/\/[^/?#]+\/?$/i.test(url.trim());
  return !!name && name === key(lead.name);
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

/**
 * How well a stated name fits: the company's own name, then its website's, then a longer or
 * shorter form. A site may also show its parent company or a branch. 0 is another company.
 */
function fit(stated: string, lead: Pick<Lead, 'name' | 'website'>) {
  const name = key(lead.name);
  const label = siteLabel(lead.website);
  if (stated.length < 4) return 0;
  if (stated === name) return 4;
  if (label.length >= 4 && stated.startsWith(label)) return stated === label ? 3 : 2;
  return name.length >= 4 && stated.startsWith(name) ? 1 : 0;
}
const slugOf = (profile: string) => key(decodeSafe(profile.split('/company/')[1] ?? ''));
/** The first of the best. */
const best = <T>(items: T[], rank: (item: T) => number) =>
  items.reduce<T | undefined>((top, item) => (top && rank(top) >= rank(item) ? top : item), undefined);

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
  const visible = own.map(({ url, html }) => ({ url, ...readPage(withoutComments(html)) }));
  // Only what a visitor can press. Text and other attributes may name a supplier or a customer.
  const { phones, linkedin } = extractContacts(
    visible.map(({ url, links }) => ({
      url,
      html: links
        // A number with its own context belongs to another numbering plan.
        .filter((link) => link.length < 500 && !/^tel:.*context/i.test(link))
        .filter((link) => /^(?:tel:|(?:https?:)?\/\/[^/]*linkedin\.)/i.test(link))
        .slice(0, 200)
        .map((link) => `<a href="${link.replace(/"/g, '')}">x</a>`)
        .join('\n'),
    })),
    lead,
  );
  const details: SiteDetails = {};
  const phone = phones.find((item) => ofCountry(item.value, lead.country));
  if (phone) details.company_phone = { value: phone.value, page: phone.page };
  const profile = best(
    linkedin.filter(({ value }) => fit(slugOf(value), lead)),
    ({ value }) => fit(slugOf(value), lead),
  );
  if (profile) details.company_linkedin = { value: profile.value, page: profile.page };
  const addresses = visible
    .flatMap(({ url, data }) => declared(data).map((item) => ({ url, item })))
    .filter(({ item }) => isOwn(item, lead))
    .map(({ url, item }) => ({
      value: declaredAddress(item.address),
      page: new URL(url).pathname,
      rank: fit(key(plain(String(item.name ?? ''))), lead),
    }))
    .filter(({ value }) => value.length >= 12 && value.length <= 300);
  const address = best(addresses, ({ rank }) => rank);
  if (address) details.address = { value: address.value, page: address.page };
  return details;
}

/** The same number however it is written: "+44 (0)20 7946 0111 x12" is "020 79460111" in Britain. */
export function sameNumber(a: string, b: string, country: string) {
  const code = countryCallingCode(country);
  const [one, two] = [a, b].map((phone) => {
    const main = phone.replace(/\(0\)/, '').split(/(?:ext|x|#|;)/i)[0].trim();
    const digits = main.replace(/\D/g, '');
    if (main.startsWith('+')) return [digits];
    if (digits.startsWith('00')) return [digits.slice(2)];
    // Most countries drop the first zero after their code. Italy keeps it.
    return [digits, code + digits, code + digits.replace(/^0/, '')];
  });
  return one.some((number) => number.length >= 6 && two.includes(number));
}

/** A saved person's own number, which would stay behind when that person is erased. */
function ofPerson(db: DB, lead: Lead, phone: string) {
  const people = db
    .prepare('SELECT phone FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  return [lead.contact_phone, ...people].some((one) => one && sameNumber(one, phone, lead.country));
}

/** Erasing a person takes their number off the company as well, when the website brought it. */
export function eraseSitePhone(db: DB, projectId: number, leadId: number, phones: string[], actor: string) {
  const lead = db
    .prepare('SELECT company_phone,country FROM leads WHERE project_id=? AND id=?')
    .get(projectId, leadId) as Pick<Lead, 'company_phone' | 'country'> | undefined;
  const phone = lead?.company_phone;
  if (!phone || !phones.some((one) => one && sameNumber(one, phone, lead.country))) return;
  if (currentOrigin(db, projectId, leadId, 'company_phone', phone) !== 'website') return;
  // The revision moves, so a form that still shows the number cannot save it again.
  db.prepare(
    `UPDATE leads SET company_phone='',updated_at=?,revision=revision+1,
      qualified_revision=CASE WHEN qualified_revision=revision THEN revision+1 ELSE qualified_revision END
      WHERE project_id=? AND id=?`,
  ).run(now(), projectId, leadId);
  recordFieldChanges(db, {
    projectId,
    leadId,
    before: { company_phone: phone },
    after: { company_phone: '' },
    origin: 'person',
    actor,
  });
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
  const blank = !before.company_phone || !before.company_linkedin || !before.address;
  const found = blank ? siteDetails(pages, before) : {};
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
        if (!value || (field === 'company_phone' && ofPerson(db, lead, value))) continue;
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
      const after = saved.length ? read() : undefined;
      if (after) resolveContactSearch(db, projectId, leadId, after);
      return saved;
    })
    .immediate();
}

/** The same from the pages IMT keeps of this company. */
export const saveStoredSiteDetails = (db: DB, projectId: number, leadId: number) =>
  saveSiteDetails(db, projectId, leadId, websitePages(db, projectId, leadId));
