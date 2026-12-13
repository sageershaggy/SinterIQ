# Task 2.6: First-email guards, plain text, no links, under 80 words, no blanks

**Phase:** 2 · **Depends on:** 0.5 (placeholder guard) · **Size:** M (2–3 days)
**Implementer:** Claude (the send path; a wrong rule here either blocks real work or lets a bad email out)
**Plan:** [plan.md](../plan.md) §5 task 2.6; strategy gap plan row "4-step sequence over 14 days" (line 84): "the first email in plain text with no links or attachments, the under-80-words guidance, and block any unfilled `{placeholder}`"

## Why
A cold first email that is long, full of links or carries a blank like `{First name}` goes to spam
or looks careless. After this task the server refuses such a first email, the composer shows the four
checks live, and the AI drafts follow the same rules.

## What exists today
- **Blanks are only half caught.** `applyMerge` recognises `{{field}}` and reports an unknown or empty
  field as missing (`server/email-blocks.ts:238-259`, regex `\{\{\s*([a-z_]{1,40})...\}\}`). The
  composer refuses a body or subject with a missing field (`server/compose.ts:350`, `:377`, `:408`, `:417`, 400
  `Fill missing message fields`), but the rich-text preview only **warns** (`checkHtml`,
  `server/email-html.ts:176-187`). A single-brace `{Company}` or a bracket `[Name]` is not a merge
  field and passes through as text. The mock-up's own sequence text uses `{Company}` and `{First name}`
  (`docs/design/imt-prototype/IMT-prototype.html` near line 5440).
- **Phase 0.5** adds the placeholder guard and the footer address check. 2.6 reuses its
  `findPlaceholders` helper; if 0.5 is not merged, 2.6 adds the helper and 0.5 imports it.
- **Length, links and images are only advice.** `checkHtml` warns about a subject over 70
  characters, claim words and more than five links (`server/email-html.ts:196-225`); there is no
  word count and no first-email rule anywhere. The composer needs at least 20 characters
  (`server/compose.ts:414`).
- **What the first email carries today:**
  - the AI craft prompt asks for "50 to 100 words" and allows `a` and `img` (`server/compose.ts:94`,
    prompts at `:84-131`); the funnel generator asks step 1 for "under 110 words" (`server/funnels.ts:309`);
  - the first-draft generator adds the booking link (`server/email.ts:406-409`);
  - every message gets the footer with an unsubscribe link, in text and HTML
    (`server/outreach.ts:227-256`), and the signature of the mailbox in the text footer (`:231-234`);
  - a funnel message gets the open-tracking pixel when `track_opens` is on, which is the default
    (`server/funnels.ts:170`, `:1693-1701`, `AGENTS.md:46`).
- **Where a first email can leave:** the composer send route (`server/compose.ts:318`), a funnel
  step 0 in the worker (`server/funnels.ts:1666-1729`), and a hand-sent message that starts a campaign
  (`server/compose.ts:355`, `:479`, `planCampaign`).
- **The preview route** returns `missing_merge_fields`, `warnings` and `block_problems`
  (`server/compose.ts:489-540`).

## What changes

### Data
None. "First" is read from the ledger.

### Server
New file `server/first-email-guards.ts`.

```ts
isFirstEmail(db, projectId, leadId): boolean
// true when: SELECT 1 FROM email_deliveries WHERE project_id=? AND lead_id=?
//            AND status IN ('SENDING','SENT','UNKNOWN') LIMIT 1   returns nothing

firstEmailProblems(input: {
  subject: string; text: string; html: string | null;
  attachments: number; inline_images: number; designed: boolean;   // designed = the old block editor
}): Array<{ code: 'PLAIN_TEXT'|'LINKS'|'TOO_LONG'|'PLACEHOLDER'|'ATTACHMENT'; message: string; severity: 'error'|'warning' }>
```
Rules, applied to the **merged** subject and body (the text the recipient reads), never to the footer
or signature:
| Code | Error when | Message |
|---|---|---|
| `PLAIN_TEXT` | the message is a block design, or its HTML holds any tag other than `p` and `br` | `A first email is plain text. Remove the formatting.` |
| `LINKS` | `<a>`, `<img>`, a `scheme://` URL or `www.` appears in the body | `A first email has no links. Add the link in your second email.` |
| `TOO_LONG` | 80 or more words (a word is a whitespace-separated token with a letter or digit) | `Under 80 words please. This one is 112.` |
| `PLACEHOLDER` | `findPlaceholders` finds anything: `{{x}}` left unresolved, `{x}`, `[x]` that is not a link label, `<<x>>`, `%X%`, `[[x]]`, `XXX`, `Lorem ipsum` | `Fill in {First name} before sending.` |
| `ATTACHMENT` | any attachment or inline image | `A first email has no attachments or images.` |
A bare domain such as `example.com` in the body is a **warning** (`LINKS`, severity `warning`), not
an error: a company name can contain one. The subject is checked for placeholders only.

`PLACEHOLDER` is checked on **every** email, first or not (the plan's "no unfilled placeholders" is
not first-email-only); the other four only on a first email.

**Where it is enforced** (server side; the UI is the visible half):
1. `POST /api/projects/:projectId/leads/:leadId/email` (`server/compose.ts:318`): after the body is
   built and before `outreach.send`, when `!input.reply_to_message_id && isFirstEmail(...)`, any
   `error` answers **400** with the first message, e.g. `A first email has no links. Add the link in your second email.`
   Placeholders answer 400 for every email. This mirrors the existing 400 `Fill missing message fields`.
2. Funnel save, `POST` and `PUT /api/projects/:projectId/funnels` (`server/funnels.ts:1271`, `:1298`):
   step 1, when it is an email, is checked as a template (a merge tag counts as one word; blanks of
   the single-brace kind are errors). Failure answers 400 in the existing format
   `Message 1 — <message>` (`assertDesignedSteps`, `server/funnels.ts:149-160`).
3. Funnel worker, step 0 of a worker-run enrollment (`server/funnels.ts:1666-1710`): the same check
   on the merged message; a problem blocks that enrollment with the message as its reason (the
   existing path for any `HttpError`, `:1758-1778`), never a silent send.
4. **No open pixel on a first email.** `issueOpenToken` is skipped when `isFirstEmail` is true
   (`server/funnels.ts:1693`): it is a hidden image. This narrows `AGENTS.md:46` and is called out in
   Open questions.
5. `POST .../leads/:leadId/email/preview` (`server/compose.ts:489`) returns
   `first_email: boolean`, `word_count: number`, `guard_problems: Problem[]` so the composer can show
   them without a failed send.

**AI drafts follow the rules.** Update `outreachCraft` (`server/compose.ts:94`): body "40 to 70 words";
add "For a first email: plain paragraphs only, no link, no image, no booking link"; the batch and
single draft prompts use only `p` and `br` when the lead has had no email. Change the funnel
generator rule at `server/funnels.ts:309` to "under 80 words, plain, no link" and
`draftFor` (`server/email.ts:354-420`) to leave the booking link out of a first email (it gains a
`first: boolean` argument; the later steps keep it).

### UI
- `src/EmailComposer.tsx`: under the editor a **checklist** that follows the preview response:
  `Plain text`, `No links`, `62 of 80 words`, `Nothing left to fill in`, each with a tick or a
  cross and the message. Send is disabled while any `error` shows. When the message is not a first
  email the checklist shows only `Nothing left to fill in`. In the mock-up this is the "Day 1:
  Email, plain text, short" card (`renderPlanSteps`).
- `src/Funnels.tsx`: the same four lines under step 1 of the editor; steps 2 to 4 have none.
- Wording rule: say what to do, not what is wrong ("Add the link in your second email").

### Access rules
- Enforced for every role that can send, including Managers; there is no override. A Manager who
  needs a link in a first email sends it from outside the app.
- Reply emails are exempt (`reply_to_message_id` set).
- The rules look only at what the sender typed and the lead's merge values; nothing personal is
  sent to a model. **Add to `AGENTS.md:49`:** "A first email to a company (no earlier SENT, SENDING or
  UNKNOWN delivery to the lead) is plain text under 80 words with no link, image or attachment, and
  every email is refused with an unfilled placeholder; the funnel open pixel is not added to a first
  email."

## Tests (write these first)
New `tests/first-email-guards.test.ts`; route cases in `tests/email-compose.test.ts`.
1. `isFirstEmail`: true with no deliveries, false after SENT, SENDING or UNKNOWN, true after only
   FAILED or BLOCKED.
2. `firstEmailProblems`: 79 words pass, 80 fail; `https://x.co`, `www.x.co`, `<a href>` fail;
   `<strong>` and `<ul>` fail `PLAIN_TEXT`; a block design fails; an inline image fails `ATTACHMENT`.
3. Placeholders: `{First name}`, `[Company]`, `<<name>>`, `%NAME%`, `[[x]]`, `{{unknown}}`, `XXX`, `Lorem ipsum`
   all fail; `{{contact_first_name|there}}` resolves and passes; a literal "[1]" footnote is not flagged.
4. Composer: a 100-word first email answers 400 with the word count and writes **no** row in
   `email_messages` or `email_deliveries`; the same text as a second email (after a SENT delivery) sends.
5. A reply (`reply_to_message_id`) with links and 200 words sends; a reply with `{Company}` answers 400.
6. Preview returns `first_email`, the count and the problems; an empty message returns `TOO_LONG` false.
7. Funnel save: step 1 with a link answers 400 `Message 1 — ...`; step 2 with the same link saves.
8. Worker: a worker-run step 0 that fails the check ends `BLOCKED` with the message and sends nothing;
   a passing one sends **without** the open pixel (assert the HTML has no `/e/o/`), while step 2 of the
   same sequence keeps it when `track_opens` is on.
9. Bare domain in the body: warning only, sends.
10. `draftFor(..., {first: true})` has no booking link; with `first:false` it does.

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] A 112-word first email with a link and `{First name}` is refused on the server with a plain message.
- [ ] The composer shows the four checks live and disables Send on an error.
- [ ] A first email through every route (composer, campaign start, worker) obeys the same rule.
- [ ] `AGENTS.md:49` and `:46` are updated in the same merge.

## Out of scope
The Day 4 email's image and a call-to-action link (Phase 4); the mailbox signature and unsubscribe
footer (they always carry the opt-out link, legally required, `server/email.ts:197`); spam scoring;
translating the checks.

## Open questions
1. **The signature.** A mailbox signature with a website link is appended to the first email
   (`server/outreach.ts:231-234`). It is not checked here. Should a signature with a link be refused
   on a first email, or is the signature fine?
2. **The unsubscribe link.** The footer carries a link, and a `List-Unsubscribe` header, on every
   message (`server/outreach.ts:227-256`). That is a legal requirement, so "no links" means "none in the
   body". Confirm that reading with Sageer.
3. **The open pixel.** Dropping it from first emails loses their open count (funnel stats count opens,
   `server/funnels.ts:399-400`). Reply rate is the measure that matters, and a hidden image is a spam
   signal on a cold first email. Confirm.
4. **Bare domains.** Warning, not error, as proposed. If deliverability testing shows a bare domain
   hurts, promote it to an error.
