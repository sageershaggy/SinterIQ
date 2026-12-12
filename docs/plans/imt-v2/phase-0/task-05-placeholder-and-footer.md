# Task 0.5: Placeholder guard and footer address check

**Phase:** 0 · **Depends on:** none · **Size:** S (≤1 day)
**Implementer:** agy (Claude reviews: it touches the send path)
**Plan:** [plan.md](../plan.md) §5 Phase 0; gap plan `docs/strategy/2026-12-12-growth-strategy-gap-plan.md:219-221`

## Why
The team starts sending real email in Phase 0 ("Send first", about 10 a day). Two mistakes
must not reach a real company: a message that still says `[Your name]` or `{company}`, and a
message with no postal address in its footer. This task stops both before step 5 (Contact)
is used at volume.

## What exists today
- **Merge fields `{{name}}` are already guarded.** `applyMerge` (`server/email-blocks.ts:238-259`)
  reports unknown or empty `{{field}}` as missing. The composer refuses to send with missing
  fields (`server/compose.ts:345-347` subject, `:373-377` HTML, `:405-407` blocks,
  `:413-415` plain text), and funnels refuse too (`server/funnels.ts:620-688`, `refuse`).
- **Other placeholder shapes are not guarded.** Single braces `{company}`, square brackets
  `[Your name]`, `[Company]`, and angle brackets `<First name>` pass through. AI drafts
  (`POST …/email/draft-ai`, `server/compose.ts:589`; the batch at `:620`) and starter
  templates (`server/email-templates.ts`) can produce them.
- **Pre-send warnings** for the HTML composer come from `checkHtml`
  (`server/email-html.ts:176`), shown by `POST …/email/preview` (`server/compose.ts:489-541`).
- **The footer** is added in `outreach.send` (`server/outreach.ts:231-255`): signature,
  sender name and address, and the unsubscribe link. It has **no postal address** unless the
  Manager typed one into the mailbox signature (`project_mailboxes.signature`,
  `server/mailbox-schema.ts:24`).

## What changes

### Data
None. The postal address lives in the existing mailbox signature for now. (A workspace
footer setting is task 6.1.)

### Server
1. **One placeholder detector** in `server/email-blocks.ts`, next to `applyMerge`:
   `unfilledPlaceholders(text: string): string[]`. It returns each distinct match, in order:
   - `{word}` or `{two words}`: single braces with 1–40 letters, digits, spaces, `_` or `-`,
     not part of `{{…}}`;
   - `[word]` up to 40 characters that contains a letter and no `http`, unless it is
     followed straight away by `(http` (a Markdown-style link; see open questions);
   - `<First name>`-style: `<` + 1–4 capitalised words + `>` in **plain text only** (HTML
     tags are parsed nodes, so check text nodes, not raw HTML);
   - the common AI leftovers, case-insensitive: `your name`, `insert`, `lorem ipsum`, `xx`,
     `tbd` inside brackets.
   Run it on the **merged** subject and the merged text, after `applyMerge`, so a real
   `{{company}}` that resolved is never flagged.
2. **Refuse to send** (400, nothing reserved, nothing logged as sent) when it finds anything:
   "Replace the placeholder before sending: [Your name]". Wire it in:
   - the composer send, `server/compose.ts:318` (all three body kinds: HTML, blocks, plain);
   - each funnel step at delivery, in `compose()` used by the tick (`server/funnels.ts`
     `compose(step, lead, …)` near `:1665`): the enrollment becomes BLOCKED with that reason,
     like other refusals (`server/funnels.ts:1755-1775`);
   - funnel save and activation (`server/funnels.ts:1271`, `:1298`, `:1328`) check the
     step templates **before** merge, so an author sees it while editing. At this point
     `{{field}}` is allowed; only the other shapes are refused.
3. **Warn in preview:** `checkHtml` (`server/email-html.ts:176`) and the plain-text preview
   add "Placeholder left in the message: [Your name]".
4. **Footer address check.** A helper `hasPostalAddress(signature: string): boolean`: true when
   the signature has a line with a digit and at least two words, or the words "P.O. Box" /
   "PO Box". This is deliberately simple.
   - Saving the mailbox (`PUT /api/projects/:projectId/mailbox/settings`,
     `server/mailbox.ts:440`) still saves, but the response and Mailbox status
     (`src/MailboxStatus.tsx`) show: "Add the company's postal address to the signature.
     Every outreach email should carry it."
   - **Sending is not refused** for a missing address in Phase 0 (it would stop today's only
     mailbox). See open questions.

### UI
- `src/EmailComposer.tsx`: the existing warning list shows the placeholder warning; the Send
  button shows the 400 message if the server refuses.
- `src/Funnels.tsx`: the step editor shows the save error under the step.
- `src/MailboxSettings.tsx` / `src/MailboxStatus.tsx`: the address warning above.
- Mock-up reference: the composer guard lines (`guard-line guard-block` in
  `docs/design/imt-prototype/IMT-prototype.html`, grep "guard-block").

### Access rules
No change. Add to `AGENTS.md` (email invariant, line 43): "A message with an unfilled
placeholder ({…}, […], <…> or an unresolved {{field}}) is never sent."

## Tests (write these first)
In `tests/email-compose.test.ts`:
1. Plain-text send with `Hi [Your name]` → 400 with the placeholder named; no
   `email_messages` row with status SENT; no `email_deliveries` row.
2. HTML send with `{company}` in a paragraph → 400.
3. Subject `Quick question for <First name>` → 400.
4. `{{company}}` that resolves → sent (201). `{{company}}` that does not resolve → the existing
   400 about missing fields (unchanged).
5. A real link `https://example.com/[path]` and an email address in angle brackets
   `Name <a@b.com>` are **not** flagged.
6. Preview returns the warning and still renders.

In `tests/funnels.test.ts`:
7. Saving a funnel whose step body has `[Insert name]` → 400 naming message 1.
8. A step with `{{first_name|there}}` saves.
9. At delivery, a merged step that still holds `{company}` → enrollment BLOCKED with the
   placeholder reason, nothing sent.

In `tests/mailbox.test.ts`:
10. Saving a signature without an address returns the warning; with "Office 12, Dubai Media
    City, Dubai" it does not.

Unit tests for `unfilledPlaceholders` in `tests/email-compose.test.ts`: a table of 15 inputs
and expected matches (including Arabic text without brackets → none).

## Acceptance
- [ ] No outreach email can leave with `{x}`, `[x]` or `<First name>` style placeholders, from
      the composer or a funnel.
- [ ] Funnel authors see the problem when saving.
- [ ] The Manager sees a warning while the mailbox signature has no postal address.
- [ ] Existing `{{field}}` behaviour is unchanged.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Plain text only, no links, under 80 words for the first email: task 2.6.
- A workspace footer with the address as its own setting: task 6.1.

## Open questions
- Should a missing postal address **block** sending, or only warn? This file warns, because
  blocking would stop today's only mailbox. If the answer is "block", the refusal goes in
  `outreach.send` before the delivery is reserved.
- Square brackets: Markdown-style `[text](url)` in a plain-text body is rare. This file
  flags `[text]` unless it is immediately followed by `(http`. Confirm that is acceptable.
