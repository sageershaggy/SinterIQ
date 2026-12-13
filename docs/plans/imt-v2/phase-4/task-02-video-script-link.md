# Task 4.2: The video: script from the DNA, link on the company, "Send the video"

**Phase:** 4 · **Depends on:** 4.5 (cost), 3.4 (DNA reader), 1.2 (stages), 1.3 (gate), 2.5 · **Size:** M (2–3 days)
**Implementer:** agy for the script prompt, the URL check and the UI; Claude for the send path (`server/compose.ts`) and the role rule
**Plan:** [plan.md](../plan.md) §5 Phase 4, task 4.2; step 5 ("video when they say yes") and step 6 of §1

## Why
When a company says yes, the BDA (or Sales, for a company that already replied) has a 90-second
script drafted from the DNA, records the video outside the app, saves the link on the company and
sends it. The system records that it was sent and when.

## What exists today
- **Mock-up.** "Draft video script" in the DNA "What to offer" card (`IMT-prototype.html:11537`)
  opens an editable dialog with "Copy script" and "Log video sent" (`:11456`, `openVideoScriptDialog`). The script is
  four timed lines from `videoScript` (`:8631`): greeting, what we saw, the offer, "Want to see it
  working?". The composer's Video channel has "Send the video" (`:12126`). **In the mock-up
  both buttons only log an event (`store.addOutreachEvent`); nothing is sent.** In the real app a
  send must go through the composer and the mailbox (`AGENTS.md` line 43: sent deliberately from the
  project's own address, logged sent or refused).
- **Eligibility** (gap plan §2, line 90): "scores of 80+, or anyone who replies".
- **The composer** is `POST /api/projects/:projectId/leads/:leadId/email` (`server/compose.ts:318`).
  Its body schema is `sendSchema` (`server/compose.ts:45-61`, `.strict()`). It renders merge fields
  with `mergeContext` / `applyMerge` (`server/email-blocks.ts:205-257`); links in HTML are
  http(s) or mailto only (`safeLink`, `shared/email-html.ts:~170-180`).
- **AI calls** use the injected `generate` (`server/app.ts:408`), config from `getAiConfig`
  (`server/ai.ts:56`); the AI suggestion limiter is `aiLimit` (`server/compose.ts:250`, 30 per
  15 minutes per user). Prompts treat lead fields as untrusted (`server/ai.ts:357`).
- **The first email** must have no links (2.6), so a video link can only appear in a later message.
- **Lead delete** removes tables by hand (`server/app.ts:2740-2790`); `email_messages` are deleted
  at `:2768`, so a table pointing at a message must be deleted before it.

## What changes

### Data
```sql
CREATE TABLE IF NOT EXISTS lead_videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  brand_id INTEGER,                                   -- brands.id (1.7)
  script_json TEXT NOT NULL DEFAULT '[]',             -- [{"at":"0:00","text":"..."}]; {{contact_first_name|there}} left unresolved
  script_facts_hash TEXT NOT NULL DEFAULT '',         -- sha256 of the facts the script was written from
  script_source TEXT NOT NULL DEFAULT 'TEMPLATE'
    CHECK(script_source IN ('AI','TEMPLATE','PERSON')),
  video_url TEXT NOT NULL DEFAULT '',
  video_host TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'SCRIPT' CHECK(status IN ('SCRIPT','READY','SENT')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  sent_message_id INTEGER REFERENCES email_messages(id),
  sent_at TEXT,
  superseded_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_current_video
  ON lead_videos(project_id, lead_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS lead_videos_sent ON lead_videos(project_id, sent_at);
```
New installer `installVideoSchema(db)` in `server/video-schema.ts`, called after `installEmailSchema`
(`server/database.ts:178`). Settings: key `video_hosts`, JSON array, default
`["loom.com","youtube.com","youtu.be","vimeo.com","wistia.com","drive.google.com"]`.

### Server
- New `server/video.ts`:
  - `isEligible(lead, stage)`: `lead.score >= 80` OR stage is `REPLIED` or later (`stageAtLeast`, 1.2).
    The 80 is a setting `video_min_score`, default 80.
  - `draftScript(db, project, lead, generate, config)`:
    1. Facts from `readDna` (3.4): the first two "What's weak" facts with quotes, the offer name and
       why, the brand name. **No contact name, email or phone, and no company email is sent to the
       model**; the greeting keeps the literal `{{contact_first_name|there}}`.
    2. Wrapped in `meteredGenerate` (4.5) with `feature:'video_script'`.
    3. Output is zod-checked: `{ scenes: [{ at: /^\d:\d\d$/, text: string 1..600 }] }`, 4 to 6 scenes,
       first at `0:00`, times increasing, at most 230 words in all (90 seconds at about 150 words a minute).
    4. **No invented numbers**: every digit sequence in a scene must appear in the supplied facts or be
       a timestamp. One retry that names the offending numbers; if still failing, or if no AI is
       configured, or the provider fails, the deterministic template (the four lines of `videoScript`,
       `:8631`, filled from the same facts) is used and `script_source='TEMPLATE'`. A missing AI key
       is therefore **not** an error for this route.
  - `parseVideoUrl(raw, hosts)`: `new URL`; protocol `https:` only; no username or password; port
    empty or `443`; length at most 500; no control characters; hostname equals a listed host or ends
    with `'.' + host`; fragment dropped. Returns `{ url, host }` or throws `HttpError(400, ...)`.
    **The link is stored and shown, never fetched** (no SSRF surface, no `server/network.ts` call).
  - `markSent(db, { projectId, leadId, videoId, messageId })`.
- `server/email-blocks.ts`: nothing new; the link goes into the message HTML as an `<a href>` built by
  the prefill route (already validated), not through a merge field.
- **Routes** (all start with `getProject(db, id, req.user)`; every lead read has `project_id`):

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/leads/:leadId/video` | any role that can open the company | 200 `{ video \| null, eligible, reason, hosts }`; 404 |
| `POST /api/projects/:projectId/leads/:leadId/video/script` | Manager, BDA (project member). Sales: 403 unless stage is `REPLIED` or later | 201 `{ video }`; 404; 409 not qualified (`assertQualified`), not eligible ("A video is made for companies scoring 80 or more, or that replied."), archived, or a SENT video exists (use `{ "new_version": true }`); 429 `aiLimit` |
| `PUT /api/projects/:projectId/leads/:leadId/video/script` | same as above | body `{ script: [{at,text}], expected_updated_at }`; 200; 400 invalid; 409 stale (`expected_updated_at` differs, as `AGENTS.md` line 42 does for status); sets `script_source='PERSON'` |
| `PUT /api/projects/:projectId/leads/:leadId/video/link` | same | body `{ url }`; 200 sets `READY`; 400 bad scheme, host not listed, credentials in URL; 409 if status is `SENT` |
| `GET /api/projects/:projectId/leads/:leadId/video/prefill` | Manager, BDA; Sales when `REPLIED`+ | 200 `{ to, subject, html, video_id }` (a short HTML body with one link, the sender's own text, the brand name); 409 when no `READY` video; the first email is never a video, so 409 if no message was ever sent to this recipient |
| `GET/PUT /api/settings/video-hosts` | `adminOnly` | 200; 400 for more than 30 hosts or a host with a path, scheme or space |
| `POST /api/projects/:projectId/leads/:leadId/email` (existing) | existing rules, plus: accepts `video_id` | see below |

  **Send path.** Add `video_id: z.number().int().positive().optional()` to `sendSchema`
  (`server/compose.ts:45`). When present: the video must be `READY` and belong to this project and
  lead (else 409); the built HTML must contain its exact URL (else 400 "The message must contain the
  video link."); a `sales` caller is allowed **only** with `video_id` and stage `REPLIED` or later
  (the exception to 1.1's "Sales cannot send outreach", see Open questions); all existing checks still
  run (qualified gate, suppression, three-email limit, archived, `beforeSend`
  revision check). After `outreach.send` returns the message id, `markSent` sets `SENT`, `sent_at`
  and `sent_message_id` in one statement. A refused or failed send leaves the video `READY`.
- Lead delete (`server/app.ts:2768`): `DELETE FROM lead_videos WHERE lead_id=? AND project_id=?`
  **before** `DELETE FROM email_messages`. Project deletion finds the table from its
  foreign keys (`server/project-delete.ts:30-60`); add a test.
- Audit events: `video.script_drafted`, `video.link_saved` (host only, not the URL path),
  `video.sent`. The script text and URL stay out of the audit detail.

### UI
- `src/CompanyVideo.tsx` (new) on the company page's Outreach tab (3.4): "Draft video script"
  (dialog with the editable script, "Copy script", "Save script"), a "Video link" field with the
  allowed hosts listed under it, status chip Script / Ready / Sent, and "Send the video", which
  fetches `/video/prefill` and opens the existing composer (`src/EmailComposer.tsx`) filled in. The
  button is disabled with the reason when there is no ready video ("Save the video link first.").
- Wording: "Video is made outside IMT. Paste the link here." and for ineligible companies:
  "A video is made for companies scoring 80 or more, or that replied."
- Mock-up: `openVideoScriptDialog` (`:11456`) and the composer's video channel (`:12126`).
- Manager: Settings area "Video hosts", a simple list editor.

### Access rules
- Manager and BDA make scripts and links; Sales only for companies at `REPLIED` or later, and only
  to send the video as a reply.
- Invariant for `AGENTS.md`: "A video link is an `https` link on the workspace's host list, stored
  and never fetched. A script is drafted from verified DNA facts only, never from a contact's name,
  email or phone, and falls back to a fixed template. A video is marked sent only from a message the
  mailbox accepted that contains its link."

## Tests (write these first)
In `tests/video.test.ts` (fake `generate` records its `input`; no network):
1. `parseVideoUrl` accepts `https://www.loom.com/share/abc` and `https://vimeo.com/123`; refuses
   `http://`, `https://evil.com/loom.com`, `https://loom.com.evil.com/x`, `https://user:pw@loom.com/x`,
   `https://loom.com:8443/x`, `javascript:alert(1)`, a 600-character URL and one with `\n`.
2. The model input contains the weak-fact text, the offer and the brand, and **does not contain** the
   contact's name, email or phone (assert on `JSON.stringify(input)`).
3. A model reply that invents "11 hours" when the facts do not contain 11 is retried once with the
   number named; still bad → template script, `script_source='TEMPLATE'`, 201.
4. No AI key configured → 201 with the template script (not 409).
5. A reply over 230 words or with scene times out of order is rejected and replaced by the template.
6. `POST .../video/script`: 403 for `sales` on a `QUALIFIED` lead; allowed for `sales` on a `REPLIED`
   lead; 404 for a project the BDA is not assigned to; 404 for a lead of another project; 409 for a
   score 70 lead at `QUALIFIED`; 201 for a score 85 lead; 409 before qualification.
7. `PUT .../script` with a stale `expected_updated_at` answers 409 and changes nothing.
8. `PUT .../link` sets `READY` and `video_host`; the audit detail has the host and not the path.
9. Prefill: 409 with no ready video; 409 when no earlier message went to this recipient; 200 otherwise
   and the HTML has exactly one `<a>` whose `href` is the saved URL.
10. Composer with `video_id`: 400 when the HTML lacks the link; 409 for a video of another lead; 200
    otherwise and `lead_videos.status='SENT'`, `sent_message_id` equal to the new `email_messages.id`.
11. A refused send (suppressed recipient) leaves the video `READY`.
12. `sales` can send with `video_id` at `REPLIED`; the same `sales` call without `video_id` is 403;
    with `video_id` at `QUALIFIED` it is 403.
13. Deleting the lead, then the project, leaves `foreign_key_check` clean.
14. One `ai_usage_events` row (`video_script`) per AI call, with summed tokens.
15. `PUT /api/settings/video-hosts`: 403 for researcher and sales.

## Acceptance
- [ ] A qualified company scoring 85 gets a script, a saved link, and a sent email carrying the link.
- [ ] Nothing about the contact's identity leaves the server in the prompt.
- [ ] The link is never fetched by the server.
- [ ] A video can only be marked sent by an accepted message that contains its link.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Recording, rendering or hosting video. The Audit sent stage and the weekly cap: 4.3. Tracking views.
- WhatsApp delivery of the link: 4.4 (the link is an ordinary text in the draft).

## Open questions
1. **Sales and sending (D11 against plan §3.2).** This task lets Sales send only the video reply to a
   company at `REPLIED` or later. Does Sageer accept that narrow exception, or should Sales ask the
   BDA to send it?
2. The 80 threshold and the host list: confirm, or change before building.
3. Is the video always 90 seconds? The mock-up says "two-minute" (`:11465`) and the strategy says 90
   seconds; this task drafts for 90 seconds.
