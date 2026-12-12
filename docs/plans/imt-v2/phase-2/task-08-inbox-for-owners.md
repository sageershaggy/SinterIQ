# Task 2.8: Inbox for owners, reply age, Interested to Give to Sales

**Phase:** 2 · **Depends on:** 2.1 (`incoming_messages.mailbox_id`), 2.2 (policy file, timezone), 1.1 (roles), 1.5 (owner), 1.8 (Give to Sales) · **Size:** M (2–3 days)
**Implementer:** Claude (it widens who can read replies; scope rules and the hand-off call)
**Plan:** [plan.md](../plan.md) §5 task 2.8; strategy gap plan row "Replies answered within 2 working hours" (line 96) and §Inbox (line 163)

## Why
A reply must be answered within 2 working hours, by the person who owns the company, who today
cannot open Mailbox. After this task each BDA has an Inbox of their own replies, sees how long each
has waited, marks one Interested, and gives that company to Sales in one step.

## What exists today
- **Browsing mail is administrator only.** `GET /api/projects/:projectId/mailbox` and the read and
  link routes use `adminOnly` (`server/mailbox.ts:514`, `:616`, `:628`); the app shows a researcher
  an alert instead of the Mailbox view (`src/App.tsx:706-715`). `AGENTS.md:54`: "browsing them is
  administrator-only; the per-lead reply list stays open to project members."
- **The per-lead reply list is open to project members:** `GET /api/projects/:projectId/leads/:leadId/incoming`
  (`server/mailbox.ts:654-672`, columns `incomingColumns`, `:60-62`). The AI classify and reply
  suggestion routes are too (`:702-802`, rate limited).
- **A reply has a category** (`INTERESTED, QUESTION, REFERRAL, NOT_NOW, NOT_INTERESTED,
  OUT_OF_OFFICE, UNSUBSCRIBE`; `shared/mailbox.ts`), set by the heuristic at link time
  (`linkedReply`, `server/mailbox.ts:161-272`) or by the AI route (`:715-736`). **Nothing lets a
  person set it**, and "conversion and interest remain team decisions" (`AGENTS.md:52`).
- **No notion of waiting or answered.** `incoming_messages` has `read_at` and `linked_at`
  (`server/workspace-schema.ts:6-17`), no "handled". The composer reply route sends with
  `reply_to_message_id` (`server/compose.ts:332-345`) and records nothing back on the incoming row.
  A delivery-failure report is filed on the lead with a notice (`server/bounces.ts:219-225`).
- **Owner** is `leads.assigned_to` (`AGENTS.md:41`). A reply that matches a lead has `lead_id`;
  unmatched mail has none (`CHECK((project_id IS NULL)=(lead_id IS NULL))`).
- **No working-hours code.** Only the recipient-country clock for scheduling (`shared/schedule.ts`).
- **Give to Sales** (task 1.8): `POST /api/projects/:projectId/leads/:leadId/handoff` with
  `{note, from_stage, from: {reply: <incoming id>} | {call: <id>} | null, to}`; the owning BDA or a
  Manager; 409 "Check and qualify this company first." before Qualified; one per company; it
  already records the INTERESTED outreach outcome, moves the stage to Replied and stops the
  company's sequences. Its dialog is `src/GiveToSales.tsx`, and 1.8 exports `recordOutcome` from
  `server/funnels.ts`. 1.8 Out of scope names this task: "the age of each reply and Interested →
  Give to Sales in the inbox".
- **Mock-up:** `renderInbox` (`docs/design/imt-prototype/IMT-prototype.html:13118`): filters
  Waiting / Interested / All with counts, "Target: reply within 2 working hours", a wait chip that
  turns to a warning at 90 minutes (`isLate = waitMinutes >= 90`), reading pane with a reply box and
  "Draft with AI" (`:11729`, `:11924`), triage pane with classify buttons; `classifyInterested`
  (`:13345-13430`) marks Interested and then opens the Give to Sales dialog with the reply text.

## What changes

### Data
```sql
ALTER TABLE incoming_messages ADD COLUMN handled_at TEXT;        -- NULL = waiting for an answer
```
(added with the helper pattern of `server/mailbox-schema.ts:44-58`; no foreign key.)
`CREATE INDEX IF NOT EXISTS incoming_waiting ON incoming_messages(project_id, lead_id, handled_at);`

A message is **waiting** when it is matched to a lead, `handled_at IS NULL`, its category is not
`OUT_OF_OFFICE`, and it is not a delivery-failure report (`notice NOT LIKE '%Delivery failure report%'`).

`handled_at` is set when: a reply is sent to it (below); a person classifies it Not now, Not
interested or Unsubscribe; the company is given to Sales from it; or a person presses **Mark as
handled**.

One-time backfill, meta key `incoming_handled_v1`, so the first day does not show months of old
mail as waiting:
```sql
UPDATE incoming_messages SET handled_at=received_at
WHERE handled_at IS NULL AND (
  received_at < :now_minus_7_days
  OR EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=incoming_messages.project_id
    AND m.lead_id=incoming_messages.lead_id AND m.status='SENT'
    AND lower(trim(m.to_email))=lower(trim(incoming_messages.from_email))
    AND m.created_at>incoming_messages.received_at));
```
`sending_policy` (2.2) gains `reply_target_minutes: 120`, `reply_warn_minutes: 90` and
`working_hours: {"start":"09:00","end":"18:00","days":[1,2,3,4,5]}` (days: Monday=1).

### Server
**Working time.** `server/working-time.ts`: `workingMinutesBetween(fromMs, toMs, tz, hours)`
counts only minutes inside the working window on working days, in the policy timezone (built on
`calendarDayInTimeZone` / `dayStartIsoInTimeZone`, `shared/lead-filters.ts:406-433`). A reply that
arrives at 18:30 has waited 0 minutes at 18:31 and 30 minutes at 09:30 the next working day.
`label(minutes)` gives `40m`, `1h 50m`, `2h 10m`.

**New file `server/inbox.ts`** installed next to `mailbox.install(app)`:
| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/inbox?filter=waiting\|interested\|all&page=` | admin; researcher (BDA) | 200 `{items, counts:{waiting, interested, all}, target:{minutes, warn_minutes}}`; 404 project the caller cannot reach (before the role check); Sales 403 |
| `PATCH /api/projects/:projectId/leads/:leadId/incoming/:messageId` | the lead's owner; a Manager | body strict `{reply_category}` one of the seven; 200 the message; 404 message not on this lead and project; 403 not the owner; 409 the message is a delivery report |
| `POST /api/projects/:projectId/inbox/:messageId/handled` | the lead's owner; a Manager | 200; 404 not in this project or not matched to a lead; 403 not the owner |

**Scope of the list.** A BDA gets only messages whose lead has `assigned_to = req.user.id`; a Manager
gets every matched message in the project. Unmatched mail is not listed (it stays in the Mailbox
view, admin only, where it can be linked). Exact SQL, ordered with the oldest waiting first and
newest otherwise, 30 a page:
```sql
SELECT i.id, i.lead_id, l.name AS company, i.from_name, i.from_email, i.subject,
       substr(i.body,1,200) AS snippet, i.received_at, i.reply_category, i.handled_at,
       l.assigned_to, EXISTS(SELECT 1 FROM sales_handoffs h WHERE h.project_id=i.project_id AND h.lead_id=i.lead_id) AS handed_off
FROM incoming_messages i JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
WHERE i.project_id=:p AND (:isAdmin=1 OR l.assigned_to=:me)
  AND (:filter='all'
    OR (:filter='waiting' AND i.handled_at IS NULL AND i.reply_category<>'OUT_OF_OFFICE' AND i.notice NOT LIKE '%Delivery failure report%')
    OR (:filter='interested' AND i.reply_category='INTERESTED'))
ORDER BY (i.handled_at IS NULL) DESC, CASE WHEN i.handled_at IS NULL THEN i.received_at END ASC, i.id DESC
LIMIT 30 OFFSET :off
```
The three counts are three `COUNT(*)` statements over the same scope. For each waiting item the
server adds `waiting_minutes` (working minutes from `received_at` to now), `wait_label`, and
`late = waiting_minutes >= reply_warn_minutes`; a handled item gets `wait_label: 'Replied'`
(or `'Archived'` for Not now, Not interested, Unsubscribe). The body is not in the list; the reading
pane uses the existing per-lead route (`GET …/leads/:leadId/incoming`), which stays open to project
members as `AGENTS.md:54` says, so this task does not widen what a member can already read; it adds
a list narrowed to what a BDA owns.

**Setting a category.** `PATCH …/incoming/:messageId` writes `reply_category` (the AI route keeps
working and a person's value wins: the AI and heuristic paths only fill an empty category,
`server/mailbox.ts:171-173`; the AI route `:725-736` is changed to skip a message whose category a
person set, tracked by `reply_category_by INTEGER`, added with `handled_at`).
- `NOT_NOW`, `NOT_INTERESTED`: sets `handled_at`.
- `UNSUBSCRIBE`: sets `handled_at` and calls 1.8's exported `recordOutcome(project, leadId,
  'UNSUBSCRIBED', 'Unsubscribe request recorded from a reply.', actor)`, which suppresses the address.
- `INTERESTED`: sets the category only. It records no outcome and moves no stage; **Give to Sales
  does that** (1.8), so a person who marks Interested and walks away has changed nothing about the
  pipeline, which keeps `AGENTS.md:52` true.
- Audit `mailbox.reply_classified` with the category, never the text.

**Replying.** In the composer send route (`server/compose.ts:332-345`, success path) when
`reply_to_message_id` is set:
```sql
UPDATE incoming_messages SET handled_at=COALESCE(handled_at,:now)
WHERE project_id=? AND lead_id=? AND lower(trim(from_email))=lower(trim(?)) AND id<=?
```
The reply goes from the mailbox that received the message (2.1's `pinnedMailboxId`) and is not
refused by the daily cap (2.2).

**Give to Sales** is 1.8's route, unchanged. This task only calls it from the Inbox with
`from: {reply: messageId}` and `from_stage` taken from the list item's lead stage; on success the
message is marked handled in the same request flow (the client calls `…/handled`, or 1.8 sets it:
prefer 1.8 setting `handled_at` for the cited reply, one line in its transaction, and this task adds
the test). A 409 from 1.8 (before Qualified, already with Sales, stale stage) is shown as is.

### UI
New `src/Inbox.tsx`, nav item **Inbox** for Manager and BDA, shown next to Mailbox (Mailbox stays
admin only and is the place for unmatched mail, folders and IMAP settings). `src/App.tsx` gets a
view `inbox`; the existing alert for researchers on `mailbox` stays.
- Header `Inbox` with `<n> waiting` and "Target: reply within 2 working hours".
- Tabs **Waiting**, **Interested**, **All** with counts.
- Rows: company, wait chip (`40m`, warning style from 90 minutes, `1h 50m`), sender, category chip
  (`Interested`, `Unsubscribe`, `OOO`), snippet. Empty state: "No replies waiting."
- Reading pane: the thread (existing per-lead messages), the reply box with **Draft with AI**
  (the existing suggest-reply route, `src/IncomingReplies.tsx` `ReplyForm`), **Send reply**.
- Triage pane: buttons **Interested**, **Question**, **Not now**, **Not interested**,
  **Unsubscribe**, **Mark as handled**. **Interested** sets the category and then opens the Give to
  Sales dialog (`src/GiveToSales.tsx`) pre-filled with the reply text, as `classifyInterested` does
  in the mock-up. If the company is already with Sales, a "With Sales" line replaces the button.
- A Manager also sees an **Owner** column and a "No owner" group for matched replies of unassigned
  companies.
- Toast "Marked interested. <company> is waiting to be given to Sales." if the dialog is dismissed.

### Access rules
- Managers see every matched reply in a project they reach; BDAs only replies of their own
  companies; Sales none (Sales sends no outreach, plan §3.2). A project the caller cannot reach
  answers 404 on every route, before the role check.
- Marking a category, handling and replying need ownership or the Manager role. The per-lead
  reading route is unchanged (open to project members).
- Inbound HTML is still never rendered and its images never fetched (`AGENTS.md:54`): the list sends
  plain text snippets only.
- **Rewrite `AGENTS.md:54` sentence** to: "Mailbox folders (Inbox, Outbox, Sent, drafts, unmatched
  mail) are narrowed to the project and browsing them is administrator-only; the Inbox
  (server/inbox.ts) lists only replies already matched to a lead, to the lead's owner (a Manager sees
  all, Sales none); the per-lead reply list stays open to project members." Add: "A reply is waiting
  until it is answered or handled; its age counts working hours in the workspace timezone."

## Tests (write these first)
New `tests/inbox-owners.test.ts`.
1. Scope: BDA A sees only replies of leads assigned to A; BDA B's reply is absent; a Manager sees
   both; an unmatched message is in neither; Sales gets 403; a researcher outside the project 404.
2. Filters and counts: waiting excludes `OUT_OF_OFFICE`, handled mail and delivery reports;
   `interested` lists the category regardless of handled; counts match the lists.
3. Order: waiting oldest first, handled after.
4. Working time: reply Friday 17:30 Dubai, now Monday 09:30 → 60 minutes; reply 18:30 → 0 at 18:31;
   weekend minutes never count; process in UTC.
5. `late` flips at 90 minutes (warn) and the target value comes from the policy.
6. Sending a reply through the composer sets `handled_at` on that message and on earlier ones from
   the same sender and lead, and the list moves it out of Waiting; the cap does not block it.
7. `PATCH` category: owner 200; other BDA 403; Manager 200; message of another lead 404; Not now
   sets `handled_at`; Unsubscribe suppresses the address (a later send answers 409); Interested
   sets nothing else (stage and `outreach_status` unchanged).
8. After a person set a category, the AI classify route does not overwrite it; an empty one it still fills.
9. Interested then Give to Sales through 1.8: 201, stage Replied, the cited message `handled_at` set,
   the sequences of the company stopped; a second try 409; before Qualified 409 with the gate text.
10. `…/handled` by a non-owner 403, wrong project 404, unmatched message 404.
11. Backfill: old messages and messages with a later sent email are handled; a 1-day-old unanswered
    reply stays waiting; running twice changes nothing.
12. The list never contains a body, an `<img>` or HTML.
13. Project-scope probe: a message id from another project answers 404 on every new route.

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] A BDA opens Inbox, sees only their replies with ages, marks one Interested and gives it to Sales
      in two clicks, and it leaves Waiting.
- [ ] A reply left over 90 working minutes shows the warning style.
- [ ] Mailbox is still administrator only; no new way to read another project's mail.
- [ ] `AGENTS.md:54` is rewritten in the same merge.

## Out of scope
Reply-time statistics and the weekly scorecard (3.6); notifying someone when a reply nears the target;
assigning a reply to someone else; linking unmatched mail by a BDA (Manager only, in Mailbox);
Sales answering replies after the hand-off (Sales sends no outreach; their calls are 1.9).

## Open questions
1. **Working hours.** Proposed Monday to Friday, 09:00 to 18:00 in the workspace timezone. The UAE
   week is Monday to Friday, but confirm the hours and whether the Manager's reply time follows the
   BDA's.
2. **Warning at 90 minutes.** Taken from the mock-up (target 120, warn 90). Keep?
3. **Reply from another mailbox.** If the receiving mailbox is paused (2.3), the reply is refused with
   a 409 (2.1 question 2). Should the Inbox offer "Send from another mailbox of this brand"?
4. **Matched to the wrong lead.** A BDA cannot relink a message (Manager only). With one inbox per
   mailbox and auto-match by Message-ID this should be rare; revisit if the Manager's unmatched list
   grows.
