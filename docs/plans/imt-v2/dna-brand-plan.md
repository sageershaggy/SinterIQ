# IMT v2 add-on: a Pomelli-style Brand DNA (plan for review)

**Status:** draft for review · 13 December 2026
**Builds on:** task 1.13 (Company DNA: sources and AI answers) and 1.14 (DNA view).
**Research:** Google Pomelli (Google Labs), Canva Brand Kit Builder, HubSpot Brand identity. Sources at the end.

## 1. What Pomelli does, and what we take from it

Pomelli (Google Labs, public beta since 28 October 2025, English only, free for now) reads a
business's **own** website and builds a **Business DNA** (now called "Business Profile"):

- **What it extracts:** tone of voice, brand colours, fonts, logo, images and values. It also
  builds a catalog and a "Brand Book".
- **What it makes:** campaign ideas and on-brand social, website and ad assets. Since
  7 December 2026 it also makes short promo videos, using the extracted colours and fonts.
- **How it is reviewed:** the user edits the profile cards and presses "Apply".
- **How long it takes:** up to 8 minutes.
- **Known weaknesses:**
  - sites with bot blocking or captchas fail
  - the AI "can sometimes modify fine details … like colors, logos"
  - one hands-on review called the image quality "not there yet"

It does **not** try to understand how a business sells, or what it should be offered.

**What this means for IMT.** We need three different DNAs, and Pomelli only covers the last two:

| DNA | About whom | Used for | Status |
|---|---|---|---|
| **A. Sales DNA** | The prospect | Qualify, choose the offer, write the email and the call script | Task 1.13 (building) |
| **B. Prospect visual DNA** | The prospect | Personalised images and mock-ups in outreach ("this is your site, with our fix") | **New** |
| **C. Our brand kit** | Our two brands | Everything we generate looks and sounds like us | **New** |

## 2. The one difference that matters: we analyse other companies

Pomelli analyses **your own** business, under Google's terms. We analyse **prospects**, who
have not agreed to anything. From the research (confirm with counsel):

- **Personal data.** Public data that names a person is still personal data. B2B outreach
  normally relies on **legitimate interest**, GDPR Art. 6(1)(f), with a written balancing test.
- **Art. 14.** It requires telling people where their data came from, at the latest at first
  contact. A short notice line in the first email's footer covers this.
- **Scraping signals.** The EDPB draft scraping guidance treats robots.txt, captchas and login
  walls as signals. We already respect robots.txt and never get past a login (task 1.13).
- **Logos and marks.** Using a **prospect's logo or brand marks** in our outreach is a
  trademark and copyright question. **No source covers it. It needs a decision (D15) before
  part B can be used in emails.**

## 3. What we build

### A. Sales DNA: improvements to 1.13 and 1.14 (borrowed from Pomelli and HubSpot)

- **Editable answers with "Apply".**
  - A BDA owner or the Manager can correct an answer.
  - The edit is stored separately, marked "Edited by <name>", and kept when the AI runs again.
  - The AI's version stays visible.
- **Source table.** Every page and capture used, with its date and status: read, blocked,
  failed, unchanged. This is task 1.14's "See sources" drawer, made a first-class part of the page.
- **"Site blocked" is an answer, not an error.** When the site refuses us (403, captcha or
  bot wall), the DNA says so. It suggests adding the company's LinkedIn page through the extension.
- **Progress.** Show the steps ("Reading 7 of 12 pages… Answering 5 questions…") and an
  expected time. Pomelli takes up to 8 minutes; ours should take 1 to 3.

### B. Prospect visual DNA (new)

Extract **without AI**, from the HTML we already store plus the site's own stylesheets. This is
deterministic and repeatable, and it avoids the "AI changed the logo" problem that Pomelli
documents.

- **Logo.** Candidates, in order:
  1. `<link rel="icon" / apple-touch-icon>`
  2. an `<img>` in the header whose alt, class or file name says "logo"
  3. `og:image`

  We store the original file and **never redraw it**.
- **Colours.**
  - `<meta name="theme-color">`
  - CSS custom properties (`--primary`, `--brand…`)
  - the most used non-grey colours in the stylesheets
  - each kept with where it came from
- **Fonts.** `font-family` in the CSS, Google Fonts or `@font-face` links, the heading font and
  the body font.
- **Images.** The hero image and up to 5 content images. URLs and sizes only; we fetch them
  only when an image is generated.
- **Review card.** The BDA sees the extracted logo, palette and fonts, can fix them, and
  presses Apply. Same pattern as part A.
- **Limits.**
  - same site only
  - robots.txt respected
  - at most 10 stylesheets and 2 MB each
  - images only from the company's own domain or its CDN

**Used for:** the Phase 4 personalised image, for example "Your booking page, with AI Lead
Desk answering at 8:40 pm" in **their** colours with their **original** logo placed, never
redrawn. The video script can also name their look. All of this only if D15 allows using
their marks.

### C. Our brand kit, for our two brands (new)

- **Extract once from our own sites,** for Innovista Digital and the second brand: logo,
  colours, fonts, voice and sample phrases. Then **fully editable** in Settings → Brands, as a
  "Brand book" panel per brand.
- **It is the hard constraint for everything generated:**
  - a locked palette and fonts in the image templates (Phase 4.1)
  - our logo placement rules
  - a voice description and "do / don't" phrases added to every email draft and video script
- **The email composer and first-email guards (2.6)** check the draft against the brand voice
  and show the differences.

## 4. Tasks

| Task | What | Depends on | Size | Phase |
|---|---|---|---|---|
| **D.1** | Sales DNA UX: editable answers with Apply (kept across re-runs), source table with status, "site blocked" as an answer, progress steps | 1.13, 1.14 | M | end of Phase 1 |
| **D.2** | Our brand kit: brand book fields on each brand (logo, palette, fonts, voice, do/don't phrases), extraction from our own site, editing in Settings → Brands | 1.7, 1.13 | M | Phase 2 (before 2.5 drafts and 2.6 guards use the voice) |
| **D.3** | Brand voice in drafts: every email draft and video script prompt includes the brand's voice and phrases; the composer shows a "voice check" | D.2, 2.6 | S | Phase 2 |
| **D.4** | Prospect visual DNA extraction: stylesheets fetched with the site crawl; deterministic logo, colour, font and image candidates; review card with Apply; "site blocked" handling | 1.13 | M | Phase 3 (with 3.4 and 3.5) |
| **D.5** | On-brand image generation rules: templates that take our kit plus the prospect's visual DNA; the original logo placed, never AI-redrawn; a switch that is off until D15 is decided | D.2, D.4, 4.1 | M | Phase 4 (folds into 4.1) |
| **D.6** | Compliance: an Art. 14 notice line in the first email footer ("We found your company on your public website"); a written legitimate-interest assessment; a privacy page on our site; a per-workspace setting for the notice wording | 0.5 | S | Phase 2 (before sending volume) |

Each task gets a full task file in the usual template once this plan is approved.

## 5. Decisions needed

| # | Decision | Proposed |
|---|---|---|
| **D15** | May outreach images show a **prospect's** logo or brand colours? | Colours and fonts yes (facts about their site). Logo only after counsel confirms. Until then images use our brand kit and their company **name** only. |
| **D16** | Who may edit DNA answers? | The BDA owner and the Manager. The AI version is kept; edits are labelled. |
| **D17** | Our brand kit: extract from our sites, or enter by hand? | Extract, then a Manager reviews and edits. |
| **D18** | Art. 14 notice wording and where it goes | A footer line in the first email, plus a privacy page. Wording reviewed by counsel. |

## 6. What we deliberately do not copy

- **Generating finished social posts and ads for the prospect.** That is Pomelli's job for its
  own user. Ours is outreach to them.
- **Letting a model redraw logos or product images.** Pomelli documents that this changes
  details. We place originals only.
- **Uploading a prospect's photos into a third-party image model** without D15 and a check of
  the model provider's terms.

## Sources

- Google Labs: [Pomelli launch](https://blog.google/innovation-and-ai/models-and-research/google-labs/pomelli/) · [Europe](https://blog.google/innovation-and-ai/models-and-research/google-labs/pomelli-in-europe/) · [7 Dec 2026 update](https://blog.google/innovation-and-ai/models-and-research/google-labs/pomelli-features-update/)
- Pomelli help: [16945066](https://support.google.com/labs/answer/16945066?hl=en) · [17090488](https://support.google.com/labs/answer/17090488?hl=en) · [17094292](https://support.google.com/labs/answer/17094292?hl=en)
- Review: [Marketing AI Institute](https://www.marketingaiinstitute.com/blog/new-google-ai-tool)
- [HubSpot Brand identity](https://knowledge.hubspot.com/branding/generate-your-brand-identity-context-with-ai) · [Canva Brand Kit Builder](https://www.canva.com/help/brand-kit-builder/)
- GDPR and scraping: [CNIL legitimate interest and scraping](https://www.cnil.fr/en/legal-basis-legitimate-interests-focus-sheet-measures-implement-case-data-collection-web-scraping) · [EDPB scraping guidelines draft](https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_2020603_webscraping_v1_en_0.pdf)
