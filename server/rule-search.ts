import type { SiteLink } from './network';

const ordinary = new Set(
  ('a an the and or for of in on to is are be has have from with that this their they which ' +
    'must should shall does about website site page company companies provide provides show shows').split(' '),
);
const words = (text: string) => text.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];

export interface RuleTerms {
  words: Set<string>;
  pairs: Set<string>;
  longer: Map<string, string[]>;
}

function stems(word: string) {
  if (!/^\p{L}{5,}$/u.test(word)) return [];
  const letters = Array.from(word);
  return [1, 2, 3].filter(n => letters.length - n >= 4).map(n => letters.slice(0, -n).join(''));
}

export function ruleTerms(criteria: string[]): RuleTerms {
  const terms: RuleTerms = { words: new Set(), pairs: new Set(), longer: new Map() };
  for (const rule of criteria) {
    let previous = '';
    for (const raw of words(rule)) {
      const word = raw.toLowerCase();
      if (ordinary.has(word) || !/^\p{L}{4,}$|^\p{Lu}+$|\p{N}/u.test(raw)) continue;
      if (previous) terms.pairs.add(previous + ' ' + word);
      previous = word;
      if (terms.words.has(word)) continue;
      terms.words.add(word);
      for (const stem of stems(word)) {
        const list = terms.longer.get(stem) ?? [];
        list.push(word);
        terms.longer.set(stem, list);
      }
    }
  }
  return terms;
}

function matches(word: string, terms: RuleTerms) {
  return [word, ...stems(word)].filter(key => terms.words.has(key)).concat(terms.longer.get(word) ?? []);
}

// Count each rule word and pair once, even when both label and address name it.
function hits(texts: string[], terms: RuleTerms) {
  const singles = new Set<string>();
  const pairs = new Set<string>();
  for (const text of texts) {
    let previous: string[] = [];
    for (const raw of words(text)) {
      const current = matches(raw.toLowerCase(), terms);
      for (const word of current) {
        singles.add(word);
        for (const before of previous) {
          const pair = before + ' ' + word;
          if (terms.pairs.has(pair)) pairs.add(pair);
        }
      }
      previous = current;
    }
  }
  return { singles, pairs };
}

export function rankLinks(links: SiteLink[], terms: RuleTerms): SiteLink[] {
  const counts = new Map<string, number>();
  const scored = links.map(link => {
    let path = '';
    try {
      const url = new URL(link.url);
      path = decodeURIComponent(url.pathname + url.search);
    } catch {
      // A malformed escape does not invalidate the label.
    }
    const found = hits([link.text, path], terms);
    for (const word of found.singles) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { link, ...found };
  });
  const common = (word: string) => links.length >= 12 && counts.get(word)! > links.length / 4;
  return scored.map(({ link, singles, pairs }) => ({
    link,
    score: [...singles].filter(word => !common(word)).length +
      3 * [...pairs].filter(pair => !pair.split(' ').some(common)).length,
  })).filter(item => item.score > 0).sort((a, b) => b.score - a.score).map(item => item.link);
}

export const omission = '\n[… text left out …]\n';

/** Keep contiguous slices of the original. Prefer a sentence boundary, then a word boundary. */
function passageEnd(text: string, start: number, size: number) {
  if (start + size >= text.length) return text.length;
  const chunk = text.slice(start, start + size);
  const sentence = Math.max(chunk.lastIndexOf('. '), chunk.lastIndexOf('? '),
    chunk.lastIndexOf('! '), chunk.lastIndexOf('\n'));
  const boundary = sentence >= size / 2 ? sentence : chunk.lastIndexOf(' ');
  return start + (boundary >= size / 2 ? boundary + 1 : size);
}

export function relevantText(content: string, terms: RuleTerms, limit: number): string {
  if (content.length <= limit) return content;
  const room = limit - omission.length;
  if (room < 3200) return room < 0 ? '' : content.slice(0, room) + omission;
  const passages = [];
  for (let start = 3000; start < content.length;) {
    const end = passageEnd(content, start, Math.min(800, room - 3000));
    const found = hits([content.slice(start, end)], terms);
    passages.push({ start, end, score: found.singles.size + 3 * found.pairs.size });
    start = end;
  }
  const selected = [{ start: 0, end: 3000 }];
  let left = room - 3000;
  for (const part of passages.sort((a, b) => b.score - a.score)) {
    if (part.end - part.start + omission.length > left) continue;
    selected.push(part);
    left -= part.end - part.start + omission.length;
  }
  selected.sort((a, b) => a.start - b.start);
  let result = '';
  let cursor = 0;
  for (const part of selected) {
    if (cursor !== part.start) result += omission;
    result += content.slice(part.start, part.end);
    cursor = part.end;
  }
  if (cursor < content.length) {
    const extra = room - result.length;
    const end = extra > 0 ? passageEnd(content, cursor, extra) : cursor;
    result += content.slice(cursor, end);
    if (end < content.length) result += omission;
  }
  return result;
}

/** Allocate short pages first so their unused space is shared by all remaining pages. */
export function budgetWebsiteText(
  pages: { content: string; url: string }[],
  terms: RuleTerms,
  truncated: Set<string>,
  budget: number,
  homeUrl: string | undefined,
) {
  const planned = pages.map(page => ({
    page, cut: truncated.has(page.content), cap: page.url === homeUrl ? 15000 : 7000,
  }));
  planned.sort((a, b) => Math.min(a.page.content.length, a.cap) - Math.min(b.page.content.length, b.cap));
  for (const [index, { page, cut, cap }] of planned.entries()) {
    const limit = Math.min(cap, Math.floor(budget / (pages.length - index)));
    const excerpt = relevantText(page.content, terms, limit - (cut ? omission.length : 0));
    page.content = cut && !excerpt.endsWith(omission) ? excerpt + omission : excerpt;
    budget -= page.content.length;
  }
}
