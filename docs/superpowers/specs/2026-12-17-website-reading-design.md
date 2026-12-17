# Website reading: find the proof before judging

**Status:** approved by the user as the step after Release 1 (17 Dec 2026). Design by Claude, root causes by agy and Claude, criticised by Codex. **Base:** `feat/imt-assistant`.

## Problem
In a check of six companies the app gave wrong or unproven answers on four, for three reasons:
1. `siteLinks` (`server/network.ts`) drops every link whose address is not a known page kind, and link text is never kept. Only links on the home page are considered. Stored Company DNA pages come back with no links at all.
2. Pages after the home page are cut at their first 7,000 characters (`server/app.ts`), with no sign that anything is missing.
3. The AI is not told which links were never opened. It claims a link is inactive, or takes a link's name as proof.

## Rules
- Generic: no industry, customer or kind of proof in code. Search words come only from the project's own approved criteria.
- No extra AI call. At most 4 extra page loads per company, within 20 seconds in all.
- Extra pages obey robots.txt, the pinned public request and the same-company host check, through the existing guarded fetch.
- Nothing already collected is removed. Menus and footers stay, because addresses and certificates live there.

## Design
**1. Keep links with their text.** `WebsitePage` gains `site_links?: SiteLink[]`, `{ url, text }`, same site, at most 150 distinct, PDFs included, text at most 80 characters. `links` and `contact_links` keep their present meaning. Stored DNA pages rebuild `site_links` from their saved HTML.

**2. Words from the rules.** New `server/rule-search.ts`, pure functions:
- `ruleTerms(criteria: string[]): RuleTerms`: lower-case words of 4 or more letters and neighbouring word pairs, without a short list of ordinary words (the, website, company, must, provide and the like).
- `linkScore(link: SiteLink, terms: RuleTerms): number`: a matching pair counts 3, a single word 1, on link text and path. A word found in more than a quarter of the site's links counts 0.

**3. Open promising links.** New `followRules(pages, terms, fetchPage, limits)` in `server/crawl.ts`, after the present reading. Round 1 opens the best unopened links with a score of 2 or more. If places remain, it opens up to 2 index-like pages (address or text such as resources, forms, downloads, documents, support, customers, partners). Round 2 does the same with links found on the pages just opened. A PDF is never opened; it is listed as not read. A failed or refused page is recorded, not retried.

**4. Keep the useful part of long pages.** `relevantText(content: string, terms: RuleTerms, limit: number): string` returns the page unchanged when it fits. Otherwise it keeps the first 3,000 characters and fills the rest with passages around the best matches, in page order, joined by ` […] `. The limits stay 15,000 and 7,000, so AI cost stays about the same.

**5. Tell the AI, and check it.** The prompt gets `links_not_read`: up to 10 promising links that were not read, with text, address and reason (PDF, failed, robots, no place left). New instruction: a link's name is not proof of what it leads to; never say a link is missing, broken or inactive because it was not read; when a rule depends on such a link, or on text marked as cut, answer UNKNOWN. The server then changes a criterion's NO_MATCH to UNKNOWN when an unread link matches a word pair of that same criterion, and says which link to check by hand.

## Tests
Proof at character 18,000 of a page is kept; a page that fits is unchanged; proof two links deep through a Resources page is found; a 120-link menu; a word common to all menu links does not steer the choice; PDF listed as unread and never opened; other hosts, private addresses, robots refusal and redirects off the site are never read; a slow site stops at 20 seconds and keeps what it has; no more than 4 extra loads; stored pages regain links; NO_MATCH becomes UNKNOWN only for the criterion that matches the unread link; exclusions are unchanged; rules about pumps, software and certificates work the same way as rules about credit forms; a company with nothing to find costs no extra load.

## Not included
Reading PDFs, running page scripts, an extra AI call to choose links, and browser automation. These belong to the paused lead investigator.
