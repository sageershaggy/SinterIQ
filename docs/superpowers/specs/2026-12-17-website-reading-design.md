# Website reading: find the proof before judging

**Status:** approved by the user as the step after Release 1 (17 Dec 2026). Design by Claude, root causes by agy and Claude, criticised by Codex. **Base:** `feat/imt-assistant`.

## Problem
In a check of six companies the app gave wrong or unproven answers on four, for three reasons:
1. `siteLinks` (`server/network.ts`) drops every link whose address is not a known page kind, and link text is never kept. Only links on the home page are considered. Stored Company DNA pages come back with no links at all.
2. Pages after the home page are cut at their first 7,000 characters (`server/app.ts`), with no sign that anything is missing.
3. The AI is not told which links were never opened. It claims a link is inactive, or takes a link's name as proof.

## Rules
- Generic: no industry, customer or kind of proof in code. Search words come only from the project's published criteria. No translation is guessed.
- No extra AI call, and no more AI text than today: all website text together stays within 64,000 characters.
- At most 4 extra page loads per check and 20 seconds of extra work in all, robots and redirects included.
- Extra pages go through the existing guarded fetch: robots.txt, pinned public request, same company host, configured DNA limits.
- A fresh stored page is never fetched again. Original page text stays untouched for health checks, snapshots and quote checks.
- A ranking only decides what to read. It is never proof.

## Where it runs
Once per check, in one of two places:
1. **During Company DNA collection** (`server/dna-sources.ts`), which the Check button runs first. The extra pages are stored like any other DNA page.
2. **In qualification** (`server/app.ts`), only when DNA was not collected for this check. It starts from the pages already read, including pages handed over by research.

Contact research (`server/enrich.ts`) and the quick import screens are unchanged: the first looks for people and company details, the second deliberately uses row data only.

## Design
**1. Links with text.** `WebsitePage` gains `site_links?: SiteLink[]`, `{ url, text }`: same site, at most 150 distinct, PDFs included, text at most 80 characters, control characters removed. `links` and `contact_links` keep their meaning. Pages loaded from stored DNA rebuild `site_links` from their saved HTML and report truthfully whether their text was cut.

**2. Words from the rules.** New `server/rule-search.ts`, pure functions:
- `ruleTerms(criteria: string[]): RuleTerms`. Unicode-normalised, lower case, hyphens as spaces. Keeps words of 4 or more letters, short identifiers written in capitals or with digits (ISO, CE, 9001), and neighbouring pairs of kept words. Leaves out a short list of ordinary words (the, website, company, must, provide and the like).
- Two words match when equal, or when both have 4 or more letters and one is the other plus an ending of up to 3 letters (fair and fairs, certificate and certificates).
- `rankLinks(links: SiteLink[], terms: RuleTerms): SiteLink[]`. Best first, only links with a match. A pair counts 3, a single word 1. On sites with 12 or more links, a word found in over a quarter of them counts nothing. Ties keep page order.

**3. Open promising links.** `followRules(pages, terms, fetchPage, { loads: 4, deadline })` in `server/crawl.ts`. First hop: up to 2 best unread links, plus 1 index-like page (resources, forms, downloads, documents, support, customers, partners, or the German equivalents downloads, formulare, dokumente, service, kunden) when one is unread. Second hop: the best unread links on all pages read so far, until 4 loads are used. A PDF is never opened. Failed and refused pages are recorded, not retried. `fetchWebsite` passes a `deadline` on to `publicRequest`.

**4. Keep what was found.** When stored pages are reused, pages that match the rules are chosen before second pages of a category, so a found page is not dropped by the page limit. Home and one page per category stay.

**5. The useful part of long pages.** `relevantText(content: string, terms: RuleTerms, limit: number): string` returns a page unchanged when it fits. Otherwise it keeps the first 3,000 characters and fills up with whole passages around the best matches, in page order, joined by `\n[… text left out …]\n`. Per page limits stay 15,000 and 7,000, with the 64,000 total. A quote is accepted only when it lies inside one passage: every existing quote check on qualification evidence refuses a quote that contains or spans the mark.

**6. Tell the AI.** The prompt gets `links_not_read`, outside the citable evidence: up to 10 promising links with text, address and reason (PDF, failed, robots, no place left). New instructions: a link's name does not prove what it leads to; never say something is missing, broken or inactive because it was not read; if a rule depends on such a link or on left-out text, answer UNKNOWN; NO_MATCH needs a page that shows it. The server does not change the AI's outcomes. It adds one gap line per promising unread link, `Check by hand: {text} ({address})`, at most 3.

The local test with real models decides whether instructions are enough. If the AI still gives NO_MATCH for an unread link, a server check is designed then, with its effect on scores measured.

## Tests
Through the real HTML extraction, not hand-made link lists:
- Check button path: a page two links deep behind Resources is stored by DNA and reaches the AI, with no second fetch.
- Direct qualification, and qualification after research, reach it too.
- A found page stored among 12 DNA pages is still used.
- Ranking for: ISO certificates with a link ISO 9001; in-house manufacturing with Manufacturing; trade fairs with Trade fair; online credit forms with Credit application; a German site where only the index page helps.
- A 120-link menu; a word in every menu link does not steer the choice; a small site with 3 links still works.
- Proof at character 18,000 is kept; a page that fits is unchanged; 12 long pages stay within 64,000 characters.
- A made-up quote across two passages is refused.
- PDF listed and never opened; other hosts, private addresses, robots refusal and redirects off the site never read; a slow site stops at 20 seconds and keeps what it has; never more than 4 extra loads.
- Website health, exclusions, scores and stored evidence format are unchanged.

## Files
`server/network.ts`, `server/rule-search.ts` (new), `server/crawl.ts`, `server/dna-sources.ts`, `server/dna.ts` and `server/check-decision.ts` (only to pass the rules on), `server/app.ts`, `server/ai.ts`, `shared/types.ts`, `shared/research.ts`, tests `rule-search` (new), `research`, `research-phase3`, `dna`, `site-health`, and the crawl rule in `AGENTS.md`.

## Not included
Reading PDFs, page scripts, an extra AI call to choose links, browser automation. These belong to the paused lead investigator.
