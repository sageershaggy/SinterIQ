# Task 3.2: The public campaign form (security-critical)

**Phase:** 3 · **Depends on:** 3.1, 1.2 (stages), 1.3 (the qualified gate), 1.7 (brand) · **Size:** L (4–5 days)
**Implementer:** Claude. This is a new route that anyone on the internet can call without signing in.
**Plan:** [plan.md](../plan.md) §5 Phase 3 row 3.2 and §7 risk "A public form brings spam and abuse"

## Why
Step 1 (Find) includes a company that finds us through an ad and fills in a form. The company
lands in the Manager's "No person yet" list as New. The route must give an attacker nothing:
no data back, no account access, no way to flood the team, and no way to learn what is in the
workspace.

## What exists today
- Two public routes already follow the safe pattern to copy:
  - `GET/POST /unsubscribe/:token` (`server/outreach.ts:336-373`): token is 64 hex, only its
    SHA-256 is stored, an unknown token answers 404, `Cache-Control: no-store`,
    `Referrer-Policy: no-referrer`, a GET never changes anything.
  - `GET /e/o/:file` (`server/funnel-opens.ts:98-135`): its own `rateLimit`, the same answer for
    every outcome, no IP or user agent stored.
  Both are installed before `installAuth` (`server/app.ts:519-520`), so they need no session.
- Global middleware that this route passes through:
  - `server/app.ts:455-476` helmet: CSP `frame-ancestors 'none'` (line 466), `form-action 'self'`
    (468), `X-Frame-Options: deny` (473). So the form can never be framed.
  - `server/app.ts:477-505` host check (a wrong `Host` is 403) and, **for `/api` only**, the
    `Origin` check and the `X-Requested-With: Innovista` header. The public form is not under
    `/api`, so it must do its own origin check.
  - `server/app.ts:517-518` `express.json` (1 MB) runs for every path. There is **no** urlencoded
    parser anywhere (`grep urlencoded server/` finds none).
  - `server/app.ts:417` `trust proxy` only when `INNOVISTA_TRUST_PROXY=1`. Production sets it
    (`docker-compose.prod.yml:49`) and nginx forwards `X-Forwarded-For`
    (`deploy/nginx/innovista-research-ai.conf:34-36`). Without it, every visitor shares the
    proxy's address and a per-IP limit would throttle everyone together.
  - nginx allows bodies up to 55 MB (`deploy/nginx/innovista-research-ai.conf:28`), so the
    application is the only body-size guard.
- Creating a company: `insertLead` (`server/lead-import.ts:458-517`), which runs `findDuplicate`
  (`:366-390`, name key then website key) and records `lead_field_history`. Its `via` type
  (`:466`) and `Lead.created_via` (`shared/types.ts:260`) have no `'campaign'`.
  `leads.created_by` is nullable (`server/account-schema.ts:15`).
- Secrets: `secrets.encrypt/decrypt` (AES-256-GCM, `server/secrets.ts:28-45`).
  **Trap:** `decrypt` returns its input unchanged when the text does not start with `enc:v1:`
  (`server/secrets.ts:41-43`), so a tampered value must be refused by checking that prefix first.
- Escaping helper: `escapeHtml` (`shared/email-html.ts:134`).
- Notifications: `notifyLead` (`server/workspace.ts:86`) writes to every admin and member of the
  project unless one `accountId` is given.
- Lead filters label `created_by IS NULL` "Before tracking" (`server/lead-filters.ts:352`, `:484`,
  `:504`); public leads would wear that label.
- Contact erasure: `DELETE /api/projects/:projectId/leads/:leadId/contact` (`server/app.ts:2828`).
- Lead deletion removes child rows by hand and by `ON DELETE CASCADE` (`server/app.ts:2736-2795`).
- Mock-up: `openCampaignForm` (`IMT-prototype.html:9197-9230`): fields Company, Your name, Work
  email, Phone, "What do you need?", button "Send", and the rule "Write the company name, and an
  email or a phone number."

## What changes

### Data
In `server/campaign-schema.ts` (created in 3.1), additive and idempotent:

```sql
CREATE TABLE IF NOT EXISTS campaign_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  campaign_revision INTEGER NOT NULL,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK(outcome IN ('CREATED','DUPLICATE')),
  company TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',
  ask TEXT NOT NULL DEFAULT '',              -- what the visitor wrote; NEVER copied to leads.notes
  consent_text TEXT NOT NULL,                -- the exact words shown beside the tick box
  consent_at TEXT NOT NULL,                  -- same instant as created_at
  erased_at TEXT,                            -- set when the personal fields were blanked
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS campaign_submissions_campaign
  ON campaign_submissions(project_id, campaign_id, id DESC);
CREATE INDEX IF NOT EXISTS campaign_submissions_day
  ON campaign_submissions(campaign_id, created_at);
CREATE INDEX IF NOT EXISTS campaign_submissions_lead
  ON campaign_submissions(project_id, lead_id);

CREATE TABLE IF NOT EXISTS campaign_form_stats (        -- counts only, no personal data
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  project_id INTEGER NOT NULL REFERENCES projects(id),
  day TEXT NOT NULL,                                    -- UTC YYYY-MM-DD
  created INTEGER NOT NULL DEFAULT 0, duplicate INTEGER NOT NULL DEFAULT 0,
  spam INTEGER NOT NULL DEFAULT 0, invalid INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0, capped INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, day)
);

CREATE INDEX IF NOT EXISTS leads_project_contact_email
  ON leads(project_id, lower(contact_email)) WHERE contact_email <> '';
```
No IP address, user agent or header is stored anywhere. Both tables carry `project_id`, so
project deletion covers them (`server/project-delete.ts:22`).

### Server
New file `server/campaign-form.ts`, `installCampaignForm(app, { db, secrets, origin })`,
installed in `server/app.ts` **beside `installUnsubscribe` (line 519), before `installAuth`**, so
it has no session and no `req.user`. Routes (all outside `/api`):

| Method and path | Caller | Answers |
|---|---|---|
| `GET /c/:token` (and `HEAD`) | anyone | 200 HTML form; 404 for a bad token, an unknown token, a DRAFT or a PAUSED campaign (one identical page); 429 |
| `POST /c/:token` | anyone | 200 the thank-you page (created, duplicate, **and** silently dropped spam all return the same page); 400 invalid (form shown again, **empty**); 403 wrong `Origin`; 404 as above; 413 body over 8 KB; 415 wrong content type; 429 rate or daily cap |
| `OPTIONS`, `PUT`, `PATCH`, `DELETE` on `/c/:token` | anyone | 405 with `Allow: GET, HEAD, POST`; **never** an `Access-Control-*` header |

Admin read (added to `server/campaigns.ts`, member access like the campaign list):
`GET /api/projects/:projectId/campaigns/:id/form-stats` returns the last 14 days of
`campaign_form_stats` (200; 404 non-member or other project's id). Manager only:
`DELETE /api/projects/:projectId/campaigns/:id/submissions/:submissionId/personal-data` blanks
`contact_name`, `contact_email`, `contact_phone`, `ask`, sets `erased_at` (200; 403; 404).

**Order of checks on `POST /c/:token`** (cheap and silent first):
1. Host check (global, `app.ts:477`).
2. Method.
3. Rate limits (below). Over a limit: 429 plain page, `Retry-After`, nothing stored except a
   `capped` or `refused` counter.
4. Token format `^[a-f0-9]{64}$`, else the same 404 page as an unknown token.
5. `Content-Type` must be `application/x-www-form-urlencoded` (a JSON body was already parsed by
   `app.ts:517` and is refused here). Else 415.
6. Body parse with `express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 20 })`
   mounted **on this route only**, with a route-level error handler that answers 413 with a small
   HTML page (not the JSON handler at `app.ts:3139`).
7. `Origin` header: if present it must equal the app origin (`INNOVISTA_ORIGIN`, or
   `http://<Host>` in development); `Origin: null` and any other origin are 403. An absent
   `Origin` is allowed (a plain form post from some browsers and privacy modes). The page sets
   `Referrer-Policy: same-origin` so a same-site post never turns its `Origin` into `null`.
8. Campaign lookup: `SELECT … FROM campaigns WHERE token_hash=?` with `hash(token)`. Not found or
   `status <> 'LIVE'` → the same 404 page.
9. Daily cap (DB): `SELECT COUNT(*) FROM campaign_submissions WHERE campaign_id=? AND created_at>=?`
   (UTC day start) `>= campaigns.daily_cap` → 429 "This form is closed for today.", counter
   `capped`.
10. Honeypot field `homepage` must be empty. If not: **silent drop** (thank-you page, counter `spam`).
11. Signed time token field `t`: must start with `enc:v1:`, decrypt with `secrets.decrypt` inside
    `try/catch`, parse `{ c: campaignId, i: issuedAtMs }`, and `c` must equal this campaign. Bad,
    missing, other campaign's or older than 2 hours → 400 ("This page is out of date. Please
    reload it and try again."), counter `invalid`. Issued less than 2 seconds ago → **silent
    drop**, counter `spam`. (`t` is made by the GET with `secrets.encrypt`, so it needs no extra
    key and no storage. It is deliberately not single-use: a ledger written on every GET would
    let a flood fill the database. The rate limits bound replay instead.)
12. Strict validation (Zod `.strict()`; a repeated or unknown field is 400):
    - `company` 1–200, `name` 0–120, `email` 0–200 through `emailAddress`
      (`server/validation.ts:56`), `phone` 0–40 through `phoneNumber` (`:60`), `ask` 0–1000,
      `consent` must equal `yes`, `homepage` and `t` as above.
    - Rule from the mock-up: `company` is required, and at least one of `email` or `phone`.
    - Normalise to NFC, trim, collapse inner spaces on single-line fields, lower-case the email.
    - Reject (400) any C0 control character (except a newline inside `ask`), DEL, and the
      bidirectional overrides U+202A–U+202E and U+2066–U+2069, in every field.
    - No consent tick → 400 and nothing is stored.
13. Spam heuristics (silent drop, counter `spam`): more than two URLs in `ask`; any `http`,
    `www.` or `<` in `company` or `name`.
14. One `BEGIN IMMEDIATE` transaction (`db.transaction(...).immediate()`), so ten parallel posts of
    the same company make one company:
    - Duplicate test: `findDuplicate(db, project.id, { name: company, website: '' })`
      (`lead-import.ts:366`) **or** `SELECT id FROM leads WHERE project_id=? AND
      lower(contact_email)=? AND ?<>''` (uses the new index). Matching is confined to the
      campaign's project, never another project.
    - **No duplicate:** `insertLead(db, project.id, lead, { origin: 'person', actor: 'Campaign form',
      via: 'campaign' })` with `contact_name`, `contact_email`, `contact_phone`, `notes: ''`,
      `list_data: {}`, `website: ''`. Then
      `UPDATE leads SET campaign_id=?, lane=?, channel=?, brand_id=?, updated_at=? WHERE id=? AND project_id=?`
      from the campaign (brand pre-set but changeable until the first email, see Open
      questions). If the campaign has `assign_to`, assign through the function task 1.5 adds
      (actor: the system, stage Assigned); otherwise the company stays New with no owner.
      Insert the `campaign_submissions` row with outcome `CREATED`.
    - **Duplicate:** change nothing on the existing company: no field, status, score, run, review,
      revision, owner, archive state or brand (`AGENTS.md`: re-importing "never touches a status,
      score, run or review"). Insert a `campaign_submissions` row with outcome `DUPLICATE` and the
      existing `lead_id`. An archived company stays archived. A suppressed email stays suppressed
      (`email_suppressions` is never written or cleared here).
    - Notify (not per submission, to avoid a flood): one `notifyLead(..., 'campaign', title)` per
      campaign per hour, title "New companies came in from <campaign name>.", to the assignee
      when there is one, else to each Manager. The title never carries anything the visitor typed.
    - `audit(db, project.id, 'Campaign form', 'campaign.submission', campaign.name + ': ' + outcome)`:
      no company name, no contact.
    - Increment `campaign_form_stats` for today (`INSERT … ON CONFLICT(campaign_id,day) DO UPDATE`).
15. Reply: 200 with the fixed thank-you page for every non-error outcome. **Nothing about the
    visitor, the company or whether it was new is ever in a response.** An error page names a
    field by its label ("Work email") and never repeats a value; the form it shows is empty.

**Rate limits** (`express-rate-limit`, memory store, same style as `funnel-opens.ts:98`; key with
`ipKeyGenerator(req.ip)` from the library so IPv6 addresses group by /56):
- All `/c/*` requests, per IP: 60 a minute.
- `POST /c/:token`, per IP and per campaign (key `ip + hash(token).slice(0,16)`): 5 per 10 minutes.
- `POST /c/*`, per IP across campaigns: 20 per hour.
- Daily cap per campaign: step 9 above. The first cap hit of a day writes one notification to the
  Manager, "<campaign name> reached its daily limit."
A limiter handler answers the same small 429 page; limits write no row except the counter.

**Headers on every response of these routes** (set in one helper, overriding helmet's):
`Cache-Control: no-store`; `X-Robots-Tag: noindex, nofollow`; `Referrer-Policy: same-origin`;
`X-Frame-Options: DENY` (kept); `Content-Security-Policy: default-src 'none'; style-src
'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` (no script at all:
the page has none); `X-Content-Type-Options: nosniff`. **No** `Access-Control-Allow-*` header, so
no other website can read a response or post with credentials (there are none to send anyway).

**Embedding and CORS policy (P3-3):** the form is a page the ad links to. It cannot be framed and
it answers no cross-origin request. Embedding on a customer website is a later, per-campaign
allow-list, not part of this task.

**The page** (server-rendered string, every value through `escapeHtml`): the brand name, the
campaign `headline` (or its name), the `intro`, the five fields, the consent tick box with the
campaign's `consent_text` and, when set, a "Privacy notice" link (`rel="noreferrer noopener"`),
the button "Send", the honeypot as an off-screen input named `homepage`
(`tabindex="-1" autocomplete="off" aria-hidden="true"`, labelled "Leave this empty"), and a hidden
`t`. Wording: closed or unknown: "This form is not available."; thank-you: "Thank you. We have
your details and will be in touch."; invalid: "Some details are missing or not valid. Please check
the form and try again."; out of date: "This page is out of date. Please reload it and try again.";
limit: "Too many requests. Please try again later."

**Fixes made in other files by this task:**
- `server/lead-import.ts:466` and `shared/types.ts:260`: add `'campaign'` to `via` / `created_via`.
- `server/lead-filters.ts:352,484,504`: "Before tracking" counts `created_by IS NULL AND
  (created_via IS NULL OR created_via <> 'campaign')`; add a creator choice "Campaign form"
  (`created_via='campaign'`). `server/team-activity.ts:102-111` needs no change (it counts only
  rows with a `created_by`).
- `server/app.ts:2828-2842`: erasing a lead's contact also runs
  `UPDATE campaign_submissions SET contact_name='',contact_email='',contact_phone='',ask='',erased_at=? WHERE project_id=? AND lead_id=?`.
- Deleting a lead removes its submissions through `ON DELETE CASCADE` (no code change; test it).

### UI
- The public page above (no React, no script).
- `src/Campaigns.tsx` (task 3.1): a "Form activity" strip per campaign from `form-stats`
  (Companies, Repeats, Blocked as spam, Refused, Closed for today), and a Manager action
  "Erase this person's details" on a submission. Mock-up: `renderCampaigns`.
- Company page "Where it came from" panel (task 3.3) shows the visitor's words from
  `campaign_submissions.ask` for as long as it is not erased.

### Access rules
- Anyone can call `/c/:token` routes; the token is the only authority, and it opens one form
  and nothing else. The route can only **create a New company or add a repeat note** in the
  campaign's own project.
- The route never reads or returns any existing company, project, account or setting.
- Invariant to add to `AGENTS.md`: "The campaign form (server/campaign-form.ts) is the third public
  route, after unsubscribe and the open image. It lives at /c/:token outside /api, so it checks
  Origin itself. The token is 32 random bytes held as a SHA-256 hash; an unknown, draft or paused
  campaign answers one identical 404. It accepts only a size-limited urlencoded POST, validated
  strictly, behind per-IP, per-campaign and daily limits, a hidden field and a signed time token;
  it returns the same page whether the company was new, a repeat or dropped as spam, never echoes
  a value, never sets CORS headers and cannot be framed. It only creates a New company or records
  a repeat; a repeat changes nothing on the existing company. The visitor's words stay in
  campaign_submissions with the exact consent text and are never copied into leads.notes. No IP
  address or user agent is stored. Erasing a lead's contact erases its submissions' personal
  fields."

## Tests (write these first)
`tests/campaign-form.test.ts`. Fixture: `createApp` with `origin: 'https://forms.example.com'`,
`generate: noAi` (pattern of `tests/team-access.test.ts:18-27`), requests with
`.set('Host', 'forms.example.com')`; admin, researcher and sales accounts; a project; one brand;
one LIVE campaign made through the API. Set `process.env.INNOVISTA_TRUST_PROXY='1'` before
`createApp` for the limit tests and vary `X-Forwarded-For`. A helper `form(token)` GETs the page
and returns its `t` value; one `post(token, fields, {age})` helper waits or rewinds the issue
time by minting `t` with `secrets.encrypt`.

Page and headers
1. GET live: 200 HTML containing the brand, headline, five fields, the consent text exactly, the
   honeypot and `t`; headers `Cache-Control: no-store`, `X-Robots-Tag`, `Referrer-Policy:
   same-origin`, `X-Frame-Options: DENY`; the CSP has `default-src 'none'`, `form-action 'self'`,
   `frame-ancestors 'none'` and no `script-src`; **no** `Access-Control-*` header.
2. The page escapes: a campaign headline of `<img src=x onerror=alert(1)>` renders as text.
3. A bad token (short, uppercase, 65 chars, with a slash) 404; an unknown 64-hex token 404; a
   DRAFT 404; a PAUSED 404; all four bodies are byte-identical.
4. HEAD and GET write nothing (row counts unchanged).
5. OPTIONS, PUT, PATCH, DELETE: 405 with `Allow`, and no `Access-Control-*` header.

Success, duplicates and no echo
6. Valid POST: 200 thank-you; one lead in the campaign's project with `created_via='campaign'`,
   `created_by` NULL, the campaign's lane, channel, brand and `campaign_id`, stage New, contact
   fields set, `notes` empty; one submission with the exact consent text, `consent_at` equal to
   `created_at`, the campaign revision, outcome CREATED; one `lead_field_history` row with origin
   `person`; one `audit_events` row with no company or contact text; one notification.
7. After a campaign edit (revision 2, new consent text), a new submission stores revision 2 and the
   new text, and the old submission keeps revision 1 and the old text.
8. With `assign_to` set the company is Assigned to that person; without it, it has no owner.
9. No echo: for created, duplicate, invalid, spam, capped and refused outcomes, the response body
   contains none of the submitted company, name, email, phone or ask strings.
10. The thank-you response is byte-identical for: a new company, a duplicate, a honeypot drop, a
    too-fast drop, a link-stuffed drop and a suppressed email.
11. Duplicate by name (`Acme Ltd`, `ACME`, `acme, ltd.`) creates no second lead; one DUPLICATE
    submission linked to the existing lead; the existing lead's every column, runs, reviews,
    status events, owner and archive state are unchanged (compare a full row snapshot).
12. Duplicate by contact email under a different company name: same result.
13. The same company name in another project creates a new lead there (matching is per project).
14. An archived duplicate stays archived; the submission is recorded.
15. A suppressed email: the company is created; `email_suppressions` is unchanged; a send to it is
    still refused 409 by the existing guard.
16. Ten parallel identical POSTs: exactly one company and nine DUPLICATE submissions.

Consent and validation
17. No tick, `consent=no`, `consent=` and a repeated `consent` all 400 with no rows.
18. Missing company; no email and no phone; invalid email; invalid phone; company 201 characters;
    ask 1001 characters; control character; U+202E; unknown field; repeated field: each 400, no
    rows, `invalid` counter up.
19. Body over 8 KB: 413 HTML; JSON body 415; multipart 415; no content type 415; none create rows.
20. Strings such as `'); DROP TABLE leads;--` and `=HYPERLINK("http://x")` are stored literally;
    the lead CSV export neutralises the formula (`AGENTS.md` CSV invariant); the notification
    title and audit text contain none of it.

Origin, host, methods
21. `Origin: https://evil.example` 403, no row. `Origin: null` 403. Matching origin 200. No
    `Origin` 200. Wrong `Host` 403 (global middleware).
22. `POST /api/...` style headers are not needed and not required; the route ignores
    `X-Requested-With`.

Abuse controls
23. Honeypot filled: 200 thank-you, no row, `spam` +1.
24. `t` missing, a plain JSON value without the `enc:v1:` prefix, a tampered ciphertext, another
    campaign's `t`, and a `t` older than 2 hours: each 400, no row.
25. A `t` issued under 2 seconds ago: silent drop, `spam` +1, no row.
26. Three URLs in `ask`: silent drop. `http://x` in `company`: silent drop.
27. Rate limit: with `X-Forwarded-For: 203.0.113.1`, five POSTs pass and the sixth is 429 with
    `Retry-After`; `X-Forwarded-For: 203.0.113.2` still passes; 61 GETs in a minute from one IP
    give 429; 21 POSTs an hour across two campaigns from one IP give 429.
28. Daily cap: with `daily_cap=3`, three accepted then 429 "closed for today", from three
    different IPs; one notification to the Manager; after the clock moves to the next UTC day it
    accepts again.
29. Pause between GET and POST: the POST is 404 and writes nothing; resume and it works.
30. Rotate the link: old token 404, new token works, an old `t` is still valid for the new token
    only if it was minted for the same campaign (it is, because `t` carries the campaign id).

Isolation and lifecycle
31. No session is needed or read: a request carrying an admin's session cookie behaves the same,
    and no response contains `csrf_token` or any account field.
32. `/api/projects/:p/campaigns/:id/form-stats` is 200 for a member, 404 for a non-member and for
    another project's campaign id; the personal-data erase is 403 for a researcher and sales.
33. `DELETE …/leads/:id/contact` blanks the lead's submissions' personal fields and sets
    `erased_at`; deleting the lead removes its submissions; deleting the project removes both new
    tables' rows with no foreign-key failure.
34. Creator facet: a campaign lead is under "Campaign form", not "Before tracking".
35. Gate cross-check (needs 1.3): Sales and a BDA asking for a New campaign lead's email or phone
    get the 409 "Check and qualify this company first".

## Acceptance
- [ ] Every step of the order of checks above exists and is tested.
- [ ] No response, log line or audit line contains a visitor's value.
- [ ] A paused, draft or unknown campaign is one identical 404.
- [ ] No CORS header, no framing, no script on the page.
- [ ] A duplicate changes nothing on the existing company.
- [ ] Consent text and revision are stored with each submission.
- [ ] Tests 1 to 35 pass; `npm test` and `npm run build` pass.
- [ ] The `AGENTS.md` invariant above is added.
- [ ] Sageer (or the advisor) approved the default consent wording before the first live campaign.

## Out of scope
Campaign setup and the page for Managers (3.1). The priority mark and the "Where it came from"
panel (3.3). Inquiries by email (strategy Phase 3, a later task). CAPTCHA (rate limits, honeypot
and the time token come first; add one only if the stats show spam getting through). Embedding on
other websites. File uploads. UTM capture.

## Open questions
1. **Consent and privacy:** is "agree to be contacted by email and phone" enough for the UAE
   (PDPL) and for UK and EU visitors (PECR, GDPR)? Needs the advisor before any live campaign.
   Also: should the form show a privacy-notice link by default (this task makes it optional)?
2. **Erasure:** when a person's details are erased, do we keep the consent text and time (no
   identity) as proof? This task keeps them.
3. **Brand:** a form company has its campaign's brand pre-set. Task 1.7 must allow the system to
   set `leads.brand_id` while it is still empty and let a person change it until the first email.
   If 1.7 forbids that, store it as `campaign_id` only and let task 2.4 read the brand from the
   campaign.
4. **Notifications:** one an hour per campaign is a guess. Is "each new company" wanted for a
   low-volume campaign?
5. **CAPTCHA:** accept the risk of none in Phase 3, with the daily cap and the stats as the
   backstop?
