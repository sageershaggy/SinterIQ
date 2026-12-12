# Task 4.1: The company image for email 2

**Phase:** 4 · **Depends on:** 4.5 (cost row), 3.4 (DNA reader), 1.7 (brand on the company), 2.5 (the Day 4 step) · **Size:** L (4–5 days)
**Implementer:** agy for the template, renderer wrapper and UI; Claude for the send-time guard in `server/outreach.ts` and the file-limit change
**Plan:** [plan.md](../plan.md) §5 Phase 4, task 4.1; step 5 of §1

## Why
Step 5 "Contact": the Day 4 second email carries one picture made for this company and this
service. The BDA can preview it, see which facts it shows, and send it. It never goes in the first
email.

## What exists today
- **Mock-up.** `renderImageChannel` (`IMT-prototype.html:8896`) shows `renderAsset`
  (`:8882`) at 16:9 and a button "Send second email with image", disabled until the first email is
  sent (`disabled: !done.email`, "Send the first email first."). Three art kinds come from the
  offer name in `assetKind` (`:8858`): `bubbles`, `dots`, `weeks`. Titles come from `assetScenes`
  (`:8865`), for example "They wrote at 8:40 pm. Who answered?". Background colour comes from
  the brand (`.asset.brand-digital`, `:3866`).
- **Email images today** are uploaded files: `email_files` (`server/email-schema.ts:9-17`), stored
  as a BLOB, kind `attachment` or `image`, checked by bytes (`server/email-files.ts:40-80`), at most
  **2,000 per project** (`fileLimits.perProject`, `server/email-files.ts:16`; counted at `:250-253`,
  refused with 409). Inline use is by `<img src="/api/projects/<id>/email/files/<fileId>">`
  (`filePath`, `shared/email-html.ts:146`), rendered as a `cid:` attachment on send
  (`server/email-html.ts:151-159`, `images: 'cid'` at `server/compose.ts:371`). The width is capped
  at 560 px (`maxImageWidth`, `shared/email-html.ts:46`).
- **What a message carried** is in `email_message_files` (`server/email-schema.ts:20-26`), written
  inside `outreach.send` (`server/outreach.ts:205-211`).
- **Every send passes `outreach.send`** (`server/outreach.ts:101`, comment at `:178`: "Every send
  passes through here"): composer (`server/compose.ts:318`), funnels (`server/funnels.ts:630-694`),
  bulk. The reservation transaction at `:166-214` is the one place that sees all of them.
- **Funnel steps carry fixed attachments** (`step.attachment_ids`, `server/funnels.ts:630-632`).
  A per-company picture cannot be a fixed attachment. Enrolled sequences cannot be edited
  (`AGENTS.md` line 44).
- **No renderer in dependencies.** See the decision in [README](README.md): `@resvg/resvg-js`.
- **Lead deletion deletes tables by hand** (`server/app.ts:2740-2790`); a new per-lead table must be
  added there. Project deletion finds tables from the schema (`server/project-delete.ts:30-60`).

## What changes

### Data
```sql
ALTER TABLE email_files ADD COLUMN generated INTEGER NOT NULL DEFAULT 0;  -- add() helper, server/email-schema.ts:34-41
CREATE TABLE IF NOT EXISTS company_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  file_id INTEGER NOT NULL REFERENCES email_files(id),
  brand_id INTEGER,                    -- brands.id from 1.7; NULL only if the brand is not chosen
  template TEXT NOT NULL CHECK(template IN ('conversation','grid','timeline')),
  facts_json TEXT NOT NULL,            -- exactly what was drawn
  facts_hash TEXT NOT NULL,            -- sha256 of facts_json
  lead_revision INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  superseded_at TEXT
);
CREATE INDEX IF NOT EXISTS company_images_lead ON company_images(project_id, lead_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS company_images_file ON company_images(file_id);
```
- A new installer `installCompanyImageSchema(db)` (new file `server/company-image-schema.ts`), called
  after `installEmailSchema` at `server/database.ts:178`. Existing rows: `generated` defaults to `0`, so
  every uploaded file keeps counting.
- **The file limit changes** at `server/email-files.ts:250`:
  `SELECT COUNT(*) count FROM email_files WHERE project_id=? AND generated=0`. A generated image
  never uses up the 2,000 uploads (about 18 new companies a day would use them in four months).
- Image facts: `{ template, headline, weak_text, weak_source, weak_date, offer_name, brand_name, colour, company_name }`.
- Size: 1120 x 630 PNG (twice the 560 px email width so it stays sharp); expected 30–80 KB, hard
  stop at 400 KB (the render is refused, never stored).

### Server
- New `server/company-image.ts`:
  - `imageFacts(db, project, lead): ImageFacts` reads the DNA (`readDna`) and the brand. It uses
    the **first "What's weak" fact that has a verified quote**; no such fact → `409 "No verified
    fact to show yet. Run the DNA check."`. The offer comes from the DNA offer; the template comes
    from a service-to-template map (`conversation` for response-time offers, `grid` for partner and
    lead-engine offers, `timeline` for delivery-capacity offers; anything else `conversation`).
    The map is a settings value (`image_template_map`, JSON), not code, so a second company can
    change it (plan §4 "configurable").
  - `buildSvg(facts): string`: one template per kind as a string builder. **Every interpolated
    value goes through `escapeXml` and a length cut** (headline 90, weak text 110, names 60). No
    `<image>`, no `<use href>`, no `<style>` from data, no external reference. Brand colour must match
    `^#[0-9a-fA-F]{6}$` or a default is used.
  - `renderPng(svg): Promise<Buffer>` loads `@resvg/resvg-js` lazily, with
    `font: { fontFiles: [Inter-Regular, Inter-Bold], loadSystemFonts: false, defaultFontFamily: 'Inter' }`,
    `fitTo: { mode: 'width', value: 1120 }`. Failure to import or render → `HttpError(503, 'Image rendering is unavailable on this server.')`.
    Font files and their licence text are committed under `server/assets/fonts/`; the Dockerfile
    already copies `server/` (`Dockerfile:83`).
  - `createCompanyImage(db, project, lead, actor)`: in one transaction: supersede the previous
    row for the lead (`UPDATE company_images SET superseded_at=? WHERE ... AND superseded_at IS NULL`),
    insert `email_files` (`kind='image'`, `generated=1`, `filename='company-<leadId>-<n>.png'`,
    `sha256`, width and height from `imageSize` at `server/email-files.ts:111`, `account_id` of the actor),
    insert `company_images`, and call `recordAiUsage` from 4.5 (`feature='company_image'`, no tokens).
  - If `facts_hash` equals the current row's, return that row and render nothing (idempotent).
- **Send-time guard** in `server/outreach.ts`, inside the reservation transaction before the
  `INSERT INTO email_deliveries` (`:196`): if any `options.files` entry is the `file_id` of a
  `company_images` row, then require a prior accepted message to that recipient:
  ```sql
  SELECT 1 FROM email_messages
  WHERE lower(trim(to_email)) = ? AND status = 'SENT' LIMIT 1
  ```
  none → `HttpError(409, 'The company image goes in the second email. Send the first email first.')`.
  The image must also belong to this project and lead (`company_images.project_id = ? AND lead_id = ?`),
  else 409 "That image was made for another company." This covers the composer, funnels and bulk
  because they all call `outreach.send`.
- **Funnel step flag.** A funnel message gets `attach_company_image: boolean` (zod, next to `attachment_ids` at
  `server/funnels.ts:190`, stored in the step JSON; allowed only on step index 1 or
  later, `400` on index 0). In `compose(...)` (`:615-696`) for mode `send`: when the flag is set,
  call `createCompanyImage` if none is current, then add the image to `files` as an inline file and
  require the step HTML to hold the placeholder `{{company_image}}`, which renders as the `<img>`
  (merge value inserted as an image node, not text). If the image cannot be made (no verified fact,
  renderer down) the delivery is **held** with the reason shown on the sequence (same path as a
  missing merge field, `refuse(...)` `:620-628`, 409); it is never sent without the image the BDA
  planned.
- Routes (project-scoped, `getProject` first; the lead is read with `project_id` in the query):

| Method and path | Who | Answers |
|---|---|---|
| `POST /api/projects/:projectId/leads/:leadId/image` | Manager; BDA who owns the lead or any BDA member of the project (ownership rule of `AGENTS.md` line 41 is for assignment, so project members here); not Sales | 201 `{ id, file_id, template, facts, url }`; 200 when unchanged; 404 project not reachable or lead not in project; 409 not qualified (`assertQualified`), no verified fact, or lead archived; 503 renderer missing; 429 rate limit (30 per 15 minutes per account, `express-rate-limit` as `server/email-files.ts:220-227`) |
| `GET /api/projects/:projectId/leads/:leadId/image` | any role that can open the company | 200 `{ current: {...} \| null, history: [{id, created_at, superseded_at}] }`; 404 |
| `GET /api/projects/:projectId/email/files/:fileId` | existing route, unchanged | the PNG, with the same `nosniff` and sandbox headers (`server/email-files.ts:296-315`) |

  The image is never public. There is no unauthenticated image URL; recipients get the inline
  `cid:` part, so no tracking or hosting is added.
- Add `company_images` (then the generated `email_files` rows with `generated=1` for the lead) to
  the lead-delete route at `server/app.ts:2740-2790` before `email_messages`, in that order.
- Add the dependency: `npm i @resvg/resvg-js` (pinned, `package.json` and lockfile).

### UI
- Company page, Outreach tab, channel "Image" (3.4 and the mock-up `renderPlanSteps`, `:8814`):
  `src/CompanyImage.tsx` (new, plain CSS file beside it). Shows the picture at 560 px, a "Facts shown"
  list (each fact with its source and date, from `facts`), a "Make a new picture" button (only
  when the facts or brand changed: otherwise disabled with "Nothing has changed"), and
  "Send second email with image", which opens the existing composer (`src/EmailComposer.tsx`)
  prefilled with the Day 4 template and the image inline. The button is disabled with "Send the
  first email first." until a first email went (the server also refuses).
- Alt text is the headline. No image of the picture is saved in the browser.
- Brand colour comes from `brands.colour` (1.7), as in the mock-up `.asset.brand-*`.

### Access rules
- Sales cannot make or send the image (it is outreach). BDA and Manager can.
- Invariant for `AGENTS.md` (also listed in the phase README): generated images are `email_files`
  rows with `generated=1`, project- and lead-scoped, outside the 2,000-file limit, attached only
  after a first email to that recipient was accepted; the SVG is built only from escaped, verified
  facts and nothing is fetched while rendering.

## Tests (write these first)
In `tests/company-image.test.ts` (injected `generate` that throws; no network):
1. Template escaping: a company name `</text><script>x</script>&"'` and a weak fact with `<` and
   `&` produce an SVG that contains the escaped text and no `<script`, no `href=`, no `<image`.
2. A weak fact with no verified quote is never drawn: with only an unquoted fact the route answers 409.
3. A brand colour `red;}</style>` falls back to the default colour.
4. `renderPng` of each of the three templates returns a Buffer starting with the PNG signature
   `89 50 4e 47 0d 0a 1a 0a`, with width 1120 and height 630 from `imageSize`, under 400 KB.
5. Rendering twice with unchanged facts creates one row and one file (`facts_hash` equal).
6. A changed weak fact creates a new row and sets `superseded_at` on the old one.
7. `POST .../image`: 404 for a researcher not assigned to the project; 404 for a lead of another
   project; 403 for a `sales` account; 409 before qualification; 409 with no verified fact; 201 for
   a qualified lead; the stored `email_files` row has `generated=1`.
8. The upload count ignores generated files: seed 2,000 uploaded files plus 1 generated; the
   next upload is refused 409, the next generated image still succeeds.
9. **Never in the first email.** Composer send with the image to a recipient with no prior `SENT`
   message: 409 "The company image goes in the second email."; after a `SENT` row exists the same
   request succeeds and `email_message_files` holds the file as `inline`.
10. An image made for lead A cannot be attached to a message for lead B (409), nor one from project 2
    to project 1 (the existing `loadFiles` also answers 400).
11. A funnel step with `attach_company_image` on index 0 is refused 400 on save; on index 1 the
    due message arrives with the image; with the lead missing a verified fact the delivery is held
    with the reason and nothing is sent.
12. Renderer missing: stub the dynamic import to throw; the route answers 503 and the server still
    boots.
13. Deleting the lead removes its `company_images` and generated `email_files` rows; project
    deletion (`server/project-delete.ts`) leaves `foreign_key_check` clean.
14. One `ai_usage_events` row (`company_image`, tokens NULL, cost 0) per new image, none for the
    idempotent repeat.

## Acceptance
- [ ] The three templates render on Windows and in the Docker image (CI or a local `docker build`).
- [ ] Email 1 can never carry a company image; email 2 and later can.
- [ ] The upload limit is unchanged for uploaded files.
- [ ] No unescaped data reaches the SVG; nothing is fetched by the renderer.
- [ ] `npm test` and `npm run build` pass; `npm audit` shows no new high finding.

## Out of scope
- The video and its script: 4.2. Generated or AI-drawn images: only if the template proves not good enough.
- Company logos on the picture (needs a fetched or uploaded logo; the brand has only a colour).
- Arabic script on the picture (see open questions).

## Open questions
1. Company names in Arabic: Inter has no Arabic glyphs, so such a name would draw as boxes. Add a
   second font (Noto Naskh Arabic, OFL) and shaping, or leave the company name off the picture and
   show only the offer and the fact? This task draws the company name; the default if undecided is
   to omit it when it contains characters outside the Latin range.
2. If the picture cannot be made when the Day 4 step is due, is it right to hold the email, or
   should it go without the picture after one working day? This task holds it.
3. Should "second email" count a message sent from another project's mailbox to the same address?
   This task counts any accepted message to that recipient (workspace-wide, matching the three-email
   limit at `AGENTS.md` line 52).
