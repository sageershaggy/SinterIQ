# Task 1.17: The v2 mock-up's visual style (tokens, type, components)

**Phase:** 1 · **Depends on:** 1.16 · **Size:** M (2–3 days)
**Implementer:** agy, reviewed by Claude with side-by-side screenshots
**Plan:** [plan.md](../plan.md) §4; mock-up `docs/design/imt-prototype/IMT-prototype.html` (`:root` tokens, `[data-theme="dark"]`)

## Why
After 1.16 the app navigates like the mock-up, but it still looks like the old app: slate and
teal colours, Inter, its own cards. The team and the testers should see the design that was
signed off.

## What exists today
- Theme tokens: `src/index.css` `:root` (`--canvas`, `--surface`, `--ink`, `--brand` #0f766e,
  `--line`…), the font Inter. Component CSS files per screen (`src/*.css`).
- Mock-up tokens (`:root` in the mock-up):
  - **Surfaces:** `--ground` #EEF1EE, `--rail` #E6EBE7, `--panel` #FBFCFB, `--panel-2`
  - **Lines:** `--line` #D5DDD8, `--line-soft`
  - **Ink:** `--ink` #17211E, `--ink-2`, `--muted`
  - **Action:** `--action` #0F6E6A, `--action-hover`, `--action-soft`
  - **Signal:** `--signal` #E0A526
  - **Deep:** `--deep` #17211E
  - **Status:** `--ok-*`, `--warn-*`, `--bad-*`; lane colours `--lane-*`
  - **Fonts:** `--font-display` Schibsted Grotesk, `--font-body` IBM Plex Sans
  - **Sizes:** `--fs-12` … `--fs-76`; shadows `--shadow-panel`, `--shadow-float`
  - **Dark theme:** `[data-theme="dark"]`

## What changes
- **Tokens.** Map the app's tokens onto the mock-up's values in one place (`src/index.css`).
  - Keep the app's token names as aliases (`--brand` → `--action`, `--canvas` → `--ground`,
    `--surface` → `--panel`, …) so screen CSS keeps working.
  - Add the mock-up's names for new CSS.
  - Bring over the dark theme the same way.
- **Type.**
  - Headings use Schibsted Grotesk; body text uses IBM Plex Sans.
  - Self-host the two fonts (woff2 in `public/fonts/`, with their OFL licences). Do not load
    them from Google Fonts: the app's Content-Security-Policy and privacy stay as they are.
- **Components to match the mock-up:**
  - buttons (primary, secondary, small)
  - chips and stage pills (the lane colours)
  - panels and cards
  - the page header
  - tables
  - dialogs
  - the Today hero ("Interested companies today", the deep panel with the signal colour)
  - the "Step n of 7" banner
  - the stage bar on the company page
- **Spacing and radius** as in the mock-up. No layout changes beyond 1.16.

### Server
None.

### Access rules
None.

## Tests (write these first)
1. A token test: every mock-up `:root` token exists in `src/index.css` with the same value
   (parse both files).
2. Fonts: the build output contains the two woff2 files, and no request goes to
   fonts.googleapis.com (check the built `index.html` and the CSS).
3. Browser check: screenshots at 1440 of Today, Companies, a company page, Sales leads and
   Settings for each role. Zero console errors, no overflow at 390.
4. Contrast: body text and buttons meet WCAG AA in light and dark (a small script using the
   token values).

## Acceptance
- [ ] Side-by-side screenshots (mock-up vs app) for Today, a company page and Sales leads look
      the same in colour, type and components.
- [ ] Light and dark themes both work.
- [ ] No external font requests.
- [ ] `npm run lint`, the tests (`--test-concurrency=4`) and `npm run build` pass.

## Out of scope
New screens or behaviour; the brand-DNA kit for generated images (dna-brand-plan.md D.2).

## Open questions
None.
