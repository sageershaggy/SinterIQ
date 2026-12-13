# Innovista Marketing Tool (IMT): growth strategy gaps and phased plan

12 December 2026, updated 13 December. This compares "Innovista – Lead Generation & Growth Strategy" (Sageer, 21 November 2026, updated 12 December) with the app on `main` (a801946) plus the team-access branch now being built.

**13 December update.** Sageer's process (`docs/design/imt-prototype/IMT-process.pdf`) and his v2 mock-up (`docs/design/imt-prototype/IMT-prototype.html`) define the flow IMT must run: seven steps, three roles. §0b describes it. §5 is re-ordered so that this flow works end to end first. The earlier analysis (§2–§4) still holds. The build plan for sign-off, with decisions and task files per phase, is [docs/plans/imt-v2/plan.md](../plans/imt-v2/plan.md).

## 0. Direction: our own engine first, then a product we sell

- **New name: Innovista Marketing Tool (IMT).** It replaces "Innovista Research AI" and the old repository and job name "SinterIQ". The name describes what the tool now does (find, qualify, reach and convert), not just research.
- **Innovista is customer zero.** Today IMT runs Innovista's own lead generation, following the strategy. Every feature is built so that a second company could use it unchanged. Innovista's lanes, plans, targets and pipeline become **settings of the Innovista workspace**, never code.
- **Archive Sintertechnik.** Sintertechnik was the first client project, and it is no longer the identity of the tool. Its project is archived (kept, read-only, out of every list). Fresh installs stop creating it as a starter project.
- **Sell IMT as a service.** Other companies get their own private IMT workspace to generate leads themselves. We offer it two ways:
  - **Self-serve:** they run it with their own team.
  - **Managed:** our Growth Desk runs it for them.

  This becomes a sixth line in the strategy's monthly plans (see §6). Innovista's own results with IMT are the first case study.

## 0b. The process IMT runs (13 December)

Seven steps and three roles. **No email or call goes out before the company is checked and qualified.**

| Step | Who | What happens | Saved as |
|---|---|---|---|
| 1 Find | Anyone | Upload a database, a lead from an online campaign form, or an inquiry (phone, email, typed in). Every company needs an email and a phone; missing ones are marked. Duplicates are skipped. | New |
| 2 Assign | Manager | One person, or share the list evenly. Can be done during the upload. | Assigned |
| 3 Check | BDA | DNA check: who they are, how they sell, what is weak, what to offer, score out of 100. Then qualified or not a fit. Email and phone stay locked until then. | Qualified |
| 4 Choose brand | BDA | A match score for each of the two brands; take the suggestion or change it. Emails go out from that brand's mailboxes. | Brand on the company |
| 5 Contact | BDA | Day 1 email, Day 2 phone call, Day 4 second email with one image made for this company, video when they say yes. | Contacted |
| 6 Give to Sales | BDA | When they say yes, with a note on what they want. Anyone in Sales can take it. | Replied |
| 7 Call and offer | Sales | Take the lead within 2 working hours, schedule the call, save the result, send the offer, then won (deal value), lost (reason) or later (date to call again). | Call booked, Proposal, Won / Lost |

"Audit sent" stays as an optional stage between Replied and Call booked.

**Daily rhythm.** Each BDA: 50 to 60 emails plus the calls due, checks new companies, gives every interested company to Sales the same day. Sales: takes each new lead within 2 working hours. Manager: gives every new company to a person and watches emails, calls and checks per person. Team result: 2 to 3 interested companies a day.

**What this adds to the 12 December plan:**

- **Three roles.** The app has administrator and researcher. Manager = administrator. BDA = researcher, renamed. **Sales is a new role**: Sales leads, Calls, Companies and Pipeline, without outreach sending.
- **Stages before Contacted.** New → Assigned → Qualified come first. "Not a fit" closes a company at the check. "Later" is an outcome with a call-back date.
- **Two brands.** Each brand has a name, its services and its own mailboxes. Every company carries one brand, suggested from a match score, and fixed after the first email so replies stay in one thread.
- **Three ways in.** Database upload with duplicate skip, missing-field flags and assign-on-upload; an online campaign form (a public form that creates a New company); an inquiry added by hand.
- **A fixed contact rhythm** (email, call, image email, video) instead of a free-form four-step sequence.
- **The hand-off to Sales** with a required note, a Sales queue with a 2-working-hour timer, call scheduling, results, and **deals at Won**. Deals move from Phase 5 to Phase 1.
- **Per-person daily targets** and a per-person table for the Manager. The live Team activity view (team-access) stays as the 30-day drill-down behind it.

**The volume check in the PDF is right.** At 55 emails a day and three emails per company, one BDA reaches about 18 new companies a day. At 2 in 100 interested, that is about 0.37 interested companies a day per person. 2 to 3 a day by email alone needs 6 to 8 people. Two BDAs give about 0.7 a day, so calls, campaign forms and inquiries must carry the rest, or the team grows. 55 emails a day also needs 2 to 3 warmed mailboxes per BDA at 20 to 30 each.

**Status mapping for existing data** (`shared/crm.ts`):

| Today | New stage |
|---|---|
| New | New, or Assigned when it has an owner, or Qualified when qualified and not yet contacted |
| Contacted | Contacted |
| Interested | Replied (with a hand-off record "given to Sales before IMT v2") |
| Meeting booked | Call booked |
| Proposal sent | Proposal |
| Won / Lost | Won / Lost |
| Not interested | Lost, reason "Not interested" |

## 1. In one paragraph

The app already does the hard part the strategy depends on: research, evidence-backed qualification, project mailboxes, three-step funnels, replies, calls and a light CRM. What is missing is the **daily sales machine** around it, and a **layout** that matches how the team works. Specifically:

- it sends from only one mailbox per project, with no daily limit per inbox and no check of sending health
- it has no lane or channel tags
- it has no "interested companies today" number and no weekly scorecard
- each company's facts are scattered across nine tabs, with no single DNA page
- rules are not learned from wins and losses
- there is no video, WhatsApp or LinkedIn tracking
- it has no deals

The layout has grown feature by feature. The same action lives in up to five places, settings are spread across four screens, and one feature has four names. The plan below fixes the layout first. It then adds the missing pieces in the strategy's own build order, so each new feature has an obvious home.

## 2. What the strategy needs, against what exists

✅ means built · ◐ means partly built · ✗ means missing.

| Strategy need | Today in the app | Gap |
|---|---|---|
| One CRM, from database to offer | ◐ The 8 lead statuses run New → Contacted → Interested → Meeting booked → Proposal sent → Won / Lost / Not interested (`shared/crm.ts`). It also has a call log, comments and a conversion dashboard | The strategy's pipeline is **Contacted, Replied, Audit sent, Call booked, Proposal, Won, Lost**, and the app has no Replied or Audit sent stage. There are no deals: no value, plan, proposal or follow-up tasks. `AGENTS.md` scope rules out deals |
| 2–3 interested companies a day | ✗ | No "today" counter against a target and no daily home page. The "Needs action today" lists sit inside the Overview dashboard |
| Weekly scorecard, reviewed every Monday | ◐ The conversion funnel counts everything up to now (`server/analytics.ts`) | No week-by-week view of: contacts reached, reply rate, positive replies, audits, calls booked and held, proposals, wins, monthly revenue added and lost, posts and videos |
| About 10 mailboxes at 20–30 emails a day each | ✗ One mailbox per project (`AGENTS.md`). The funnel tick sends 1 message per minute per project, with no daily cap | Several mailboxes per project, a daily cap per inbox, rotation, a warm-up state, SPF/DKIM/DMARC checks (none in code) and bounce rate per mailbox |
| 4-step sequence over 14 days | ◐ Funnels have at most 3 steps (`server/funnels.ts:210,829`), with A/B variants, stop on reply and opt-out | Allow 4 steps. Add send-time guards: the first email in plain text with no links or attachments, the under-80-words guidance, and **block any unfilled `{placeholder}`** |
| Opt-out line and company address | ✅ Opt-out with a named sender (`server/email.ts:197`), immediate suppression and bounce suppression | Check that the company postal address is in every footer (not found in code) |
| Tag every lead by lane and channel | ✗ (only `source` and service-fit categories exist) | Lane (Partner Tech, UAE SMEs / RAKEZ, US/UK agencies) and channel (email, LinkedIn, referral, Upwork, inbound, event) on each company, used in the scorecard |
| Company DNA: who, how they sell, what's weak, what changed, what to offer | ◐ The pieces exist: quote-verified facts, site health, signals, service fit, best service, contacts, and per-field source and date (`lead_field_history`) | They are spread over 9 lead tabs. There is no single profile, no scheduled refresh (weekly for scores of 80+, monthly for 50–79) and no "what changed" note |
| Rules learned from qualified, won and lost companies | ◐ Feedback feeds the training library, and an administrator publishes versioned rules | No rule *suggestions* from outcomes, and no batched publish that marks older results for requalification |
| Free 15-minute AI Lead Audit, at most 10 a week | ✗ | An "Audit sent" stage, a link to the audit video on the company, and a weekly cap with a counter |
| One video per company (scores of 80+, or anyone who replies) | ✗ (made outside the app) | A video script drafted from the DNA, the video link saved on the company, and the eligibility rule |
| WhatsApp, only after opt-in | ✗ (`whatsapp` appears only in the import mapping) | An opt-in record (who, when, how), a draft from the DNA, and click-to-chat sending first. Replies and the Business API later, after legal advice |
| LinkedIn: 15–20 requests a day per profile | ✗ (the extension can capture a LinkedIn contact) | Log a request, an accept and a message on the company, with a daily count per sender |
| Partners and referrals (RAKEZ, consultants) | ✗ | Referral as a channel, with the partner's name. Fee tracking stays outside the app for now |
| Upwork, 3–5 proposals a day | ✅ Upwork signals, stage, owner, winability and AI proposal drafts | Counts go into the scorecard |
| Purchased databases | ◐ The Apollo index (up to 50 MB) and CSV/XLSX import with screening | A short list of the databases we own, with licence notes. This is mostly a decision, not code |
| Replies answered within 2 working hours | ◐ Replies show in Mailbox (administrators only) and on the lead | The person who owns the outreach (for example Shahmin) cannot open Mailbox. Replies need one inbox for the owner, showing how long each reply has waited |
| UAE calling hours (9 am – 6 pm) | ✗ | A warning in Calls outside those hours, plus an advisor's confirmation (strategy QC flag 3) |

**Not software** (the strategy owns these; the app only records their results): website fixes, case studies, outreach domains and warm-up, titles and signatures, LinkedIn profile rewrites, content production and events.

## 3. Layout problems found in the code

The new layout in §4 removes each of these.

- **One action in many places.**
  - Workspace settings is linked from 3 places, and All projects / New project from 3 (`src/App.tsx`, `src/ProjectSwitcher.tsx`, `src/Settings.tsx`).
  - The account menu is drawn twice: in the sidebar footer and in the header.
  - Qualification progress shows in the header, the lead list and the training library.
  - "Add to campaign" is reachable from 5 places.
  - Replies can be read and answered both in Mailbox and on the lead.
- **Settings spread across screens.**
  - Alert webhooks are per project but sit in Workspace settings.
  - Mailbox settings sit under the project's Mailbox.
  - Signal sources sit at the bottom of Signals.
  - The booking link and outreach proof sit inside the mailbox settings.
  - Web search is split over 3 panels, and Upwork over 2 screens.
- **One thing, several names.**
  - Email funnels, Campaigns and sequence.
  - Research history, Research log and activity.
  - Lead research, "Find the right fit" and Company.
  - Training library, Source library and rubric.
  - All projects, Your workspace and Project library.
  - Project settings and Edit project context (the same modal).
- **Overloaded screens.**
  - Workspace settings has about 29 actions on one page.
  - The lead list has 17 actions.
  - Signals has 16 or more.
  - Training has 12.
  - Lead detail has 8 header controls and 9 tabs.

## 4. The target layout

**Rules:**
- **Configurable, not hard-coded.** Lanes, offers and plans, pipeline stages, daily targets, scorecard lines, sequence templates and the email footer all belong to the workspace. Innovista's choices are the first workspace's settings, and a new customer starts from a neutral template.
- Every feature has one home, and one name, used the same in the UI, the routes and the docs.
- Other screens may *link* to that home, but they never rebuild it.
- A screen has at most one primary button. Everything else sits in a menu or on the row.

### Workspace level (left sidebar, top)

- **Today**: everyone's home page.
  - "Interested companies today: 1 of 2–3"
  - My tasks: replies waiting (with their age), calls due, follow-ups due, audits to record and sequence steps to approve
  - This week's scorecard in one line
- **Projects**: the project list. New project is created only here.
- **Settings**: one page with tabs.
  - **Team**: people, roles, projects and invites (from team-access)
  - **Mailboxes**: every sending inbox for every project, with daily cap, warm-up, SPF/DKIM/DMARC and bounce rate
  - **Data & AI**: the AI provider; search and discovery (Tavily, Places and web search together); Jev; the Apollo index and purchased databases; usage and caps
  - **Integrations**: Upwork, the Chrome extension and alert webhooks
  - **My account**

### Project level (left sidebar, under the chosen project)

1. **Companies** (today's "Lead research" and "Review queue", merged)
   - Review becomes a saved filter, not a separate page.
   - The toolbar has one primary button, **Add companies**, which opens Import, Discover or Add one.
   - The bulk bar keeps only Qualify, Assign, Add to sequence and Change status. Everything else goes into a "More" menu.
2. **Signals**: posts, jobs and Upwork. Its sources move to Project settings.
3. **Pipeline**: a board by stage (Contacted → Replied → Audit sent → Call booked → Proposal → Won / Lost), filtered by lane and owner. Deals live here, from Phase 5.
4. **Outreach**
   - **Sequences**: the single name for funnels and campaigns
   - **Inbox**: the project's replies, open to the outreach owners and not only administrators, showing how long each reply has waited
   - **Calls**
5. **Training**: sources, rules, suggested rules and versions.
6. **Project settings**: one page, opened from a gear icon in the project header.
   - Context and lanes / offers
   - Sending mailboxes
   - Booking link and proof
   - Signal sources
   - Alerts

   The Overview page is dropped. Its stats move to Today and Pipeline, and its activity list moves to the company page and Training.

### Company page (replaces lead detail's 9 tabs)

- **Header**: name, lane, stage, owner, score and one primary action, which is the next step (for example "Send step 1", "Log call" or "Record audit").
- **Profile**: the DNA sections.
  - Who they are
  - How they sell
  - What's weak
  - What changed
  - What to offer

  Every fact shows its source and date. Contacts sit here.
- **Outreach**: one timeline of email, LinkedIn, video, WhatsApp and calls. One composer, with a channel switch.
- **Qualification**: reasoning, evidence, review and training feedback.
- **Activity**: status history, comments and the research log.

## 5. Phased plan

The phases follow the strategy's own build order (§ "Build order") and its rule of "gates before volume". Each phase gets its own short spec and Sageer's approval before any code, as the strategy asks.

### Phase 0: decide and start sending (this week, almost no code)

- **Decisions for Sageer** (strategy pp. 20–21, plus these):
  - widen `AGENTS.md` scope to allow deals and multi-mailbox sending, while still ruling out unrestricted blasts
  - the pipeline stage names
  - the three lanes
  - about 10 mailboxes
  - list the purchased databases
  - confirm that a "lead" means an interested company
  - approve the name Innovista Marketing Tool (IMT) and archiving Sintertechnik
  - approve selling IMT to other companies (self-serve and managed), starting with one install per customer (Phase 6)
- **Decisions from the 13 December process** (PDF p. 3, plus the ones the mock-up leaves open):
  1. Is 50 to 60 emails a day per person or for the team? (Per person needs 2 to 3 warmed mailboxes per BDA; see §0b.)
  2. The second brand's name and services.
  3. Who works in business development, and who in Sales. This sets the roles in Phase 1.
  4. The score that qualifies (the mock-up uses 60 out of 100). It becomes a workspace setting.
  5. Which databases we upload, and whether we may email those contacts (PDPL, UK and EU rules).
  6. Which mailboxes send for each brand.
  7. Who sends the audit (BDA or Sales), and whether "Audit sent" stays.
  8. When a "Later" date comes round, does the company go back to the same Sales person?
  9. Which brand do companies already contacted keep? (Proposed: the brand of the mailbox that sent the first email.)
- **Start mailbox warm-up now.** New mailboxes need about three weeks, so this is the longest lead time in the plan. Buy the domains and start warm-up for both brands this week, outside the app.
- **Widen `AGENTS.md` scope and invariants** before Phase 1 code: a Sales role, brands, several mailboxes per brand, deals, and a public campaign form. Today's invariant "a mailbox belongs to exactly one project" becomes "one project and one brand".
- Finish and ship **team-access**, which is in progress: one sign-in, invites, roles, the owner column and team activity. Shahmin needs it to work leads as their owner.
- **Send first** with what exists. Use one mailbox, the 87 qualified companies that have an email address, and about 10 a day. This tests the message.
- Small fixes:
  - check that the company address is in the footer
  - stop a funnel step from sending while it still holds an unfilled `{placeholder}`
- **Archive Sintertechnik.**
  - Add a project **Archive** action for administrators. It is hidden from lists and the switcher, read-only, still exportable, and can be restored. Today the only option is Delete (with a snapshot), which is too final.
  - Archive the Sintertechnik project in production.
  - On a fresh install, stop seeding it (`server/database.ts:203-259`) and stop fetching its website at boot (`server/bootstrap.ts`). Start empty, with a "Create your first project" step.
  - Remove the Sintertechnik references from build and deploy:
    - `Dockerfile:87-88`, which copies `docs/sintertechnik-training.md`
    - the `sintertechnik.db` notes in `Jenkinsfile` and `docker-compose.prod.yml`
    - the copy examples in `src/Settings.tsx:82`
    - the legacy import in `server/legacy.ts`, which stays only for reading old data
- **Rename to Innovista Marketing Tool (IMT)**, in one pass after team-access merges:
  - the UI brand and page titles
  - email copy (for example the password-link subjects)
  - the extension name ("Send to IMT")
  - README and AGENTS
  - the Docker image and container names
  - the Jenkins job (`sinteriq` → `imt`)
  - the GitHub repository

  The production URL `innovista-research-ai.zengineeringapp.com` changes only with a redirect, because the extension, links already sent and unsubscribe links point at it.

**Gate:** the first replies come in, and the message is judged.

### Phase 1: the flow works end to end, thin (weeks 1–3)

One real company can go from New to Won or Lost, handled by three different people. Each step is the simplest version that works. The v2 mock-up is the reference for every screen.

- **Roles.** Manager (administrator), BDA (researcher, renamed) and a new **Sales** role. The stored role stays the access boundary. Sales reaches Sales leads, Calls, Companies and Pipeline of its projects, and cannot send outreach.
- **"View as" is for the Manager only.** The Manager can look at IMT as any BDA or Sales person, to see their Today and queues. BDA and Sales never see the switcher and only ever see their own view. While viewing as someone, a bar shows "Viewing as Shahmin, BDA" with "Back to my view". The view is read-only, so actions are never taken in another person's name, and each switch is written to the activity log. The server checks the signed-in account's role, never the viewed one.
- **Stages** New → Assigned → Qualified → Contacted → Replied → (Audit sent) → Call booked → Proposal → Won / Lost, plus "Not a fit" at the check and "Later" with a date. Existing leads are migrated with the mapping in §0b. Stages are a workspace setting, not code.
- **Step 1 Find.** Upload with duplicate skip, a mark on rows missing email or phone, and assign-on-upload (one person or share evenly). "Add one" for an inquiry. Anyone can add.
- **Step 2 Assign.** The Manager's "No person yet" list, Assign and Assign all, share evenly. Lead ownership reuses `leads.assigned_to` and the team-access rules.
- **Step 3 Check.** The DNA check reuses research and qualification. The qualify threshold (default 60) is a setting. **The server refuses** to send an email to, or reveal the email and phone of, a company that is not qualified. The UI lock alone is not enough.
- **Step 4 Brand, manual.** Two brands in Settings (name and services). A brand picker on the company, fixed after the first email. The suggestion from a match score comes in Phase 2.
- **Step 5 Contact** uses what exists: the one project mailbox and the call log.
- **Step 6 Give to Sales** from a reply or a saved call, with a required note.
- **Step 7 Sales leads.** Tabs New, Call to schedule, Call booked, Offer waiting, Later, Won or lost. Take, a waiting timer against 2 working hours, schedule a call (Dubai time, phone or video, who calls), call result, and the **deal** at Won (plan, setup fee, monthly value, minimum term), the reason at Lost, the date at Later.
- **Today per role** (Manager, BDA, Sales) as in the mock-up, with the Manager's per-person table linking to the live Team activity view.
- **Company page** header with "Step n of 7" and one next action.

**Gate:** three people run five real companies through all seven steps in production, and the Manager can see where each one is.

### Phase 2: contact at volume, by brand (weeks 3–6)

- **Brand mailboxes.** Several mailboxes per brand, a daily cap per inbox (default 25), rotation across healthy inboxes, a warm-up flag, an SPF/DKIM/DMARC check on save, and bounce rate per mailbox with automatic pausing above 2%. Mailboxes warmed since Phase 0 are added here.
- **Brand suggestion.** A match score for each brand from the DNA and service fit, with the reason, and the suggested brand pre-selected.
- **The contact rhythm.** Day 1 plain-text email (no links or attachments, under 80 words, block any unfilled `{placeholder}`), Day 2 a call task with the script on screen, Day 4 the second email. Sequences become this rhythm's template, configurable per workspace.
- **Daily target per BDA** (50 to 60 emails) with progress on Today, and counts of emails, calls and checks per person.
- **Inbox for owners** with "Interested → Give to Sales" and the age of each reply.

**Gate:** about 100 new contacts a day are reachable, and the bounce rate stays under 2%.

### Phase 3: more ways in, and the company DNA (weeks 6–9)

- **Online campaign forms.** A campaign (name, channel, brand, service, lane) with a public form. A submission creates a New company marked "They came to us", ahead of the queue. The form is a new public endpoint: rate limits, a spam check, consent wording, and no data returned to the visitor.
- **Inquiries** by email into the same intake (phone and typed-in already work from Phase 1).
- **Company page** with the Profile, Outreach, Qualification and Activity tabs from §4. **Scheduled refresh** (weekly for 80+, monthly for 50–79) with a "what changed" note on Today.
- **Weekly scorecard** under Pipeline, by lane, brand and channel.

**Gate (strategy, week 6):** an email reply rate of 4% or more before adding volume. Otherwise fix the message first.

### Phase 4: image, video and WhatsApp (weeks 8–12)

- **Image.** One picture per company for the Day 4 email, built from a template filled with DNA facts (for example "They wrote at 8:40 pm. Who answered?"). Template first, generated images only if the template is not good enough.
- **Video.** A 90-second script from the DNA (their problem, what we saw, the service, the next step), the video link saved on the company, "Send the video" when they say yes, and "Audit sent" with the 10-a-week cap. AI cost tracked per image and video.
- **WhatsApp:** an opt-in record (source, date, wording), a draft from the DNA, click-to-chat sending, and no sending without opt-in. Business API sending and replies only after the advisor's check (QC flag 3).

### Phase 5: rules that learn (weeks 10–13)

- Suggested rules from comparing qualified, won, lost and "not a fit" companies (for example "clinics with no online booking"), each with its evidence counts.
- A person approves each rule. Approved rules are batched into one published version, which marks older results for requalification.
- Won and Lost add monthly revenue added and lost to the scorecard (deals exist from Phase 1).

### Phase 6: IMT for other companies (workspaces), weeks 12–18

**Do one design decision before Phase 1 code.** Choose between:
- **Shared IMT with workspaces** (one install, many companies), or
- **One install per customer** (a separate container and database each).

The code today is single-company. It has one `settings` table and accounts that span the whole install, and no organization layer exists anywhere (`server/database.ts:65-75`).

**Recommendation:** one install per customer for the first 3–5 customers, because it needs almost no code, and keeps each company's data fully separate by construction. Move to shared workspaces once there are more customers than we can deploy by hand. Phases 1–5 must stay "configurable, not hard-coded" (§4) either way, so both paths remain open.

What selling IMT needs, in order:

1. **Workspace profile.** Company name, logo, sending address and footer, time zone, lanes and offers, pipeline stages, daily target and scorecard. Innovista's values move here from the strategy.
2. **Onboarding wizard.** The steps:
   1. company and offers
   2. first project and an ideal-customer description (the training library already does the analysis)
   3. connect a mailbox and check its sending health
   4. import a list or discover companies
   5. invite the team

   Templates (Partner Tech, local SMEs, agencies) are built from what works for Innovista.
3. **Keys and limits per workspace.** Each workspace either uses its own AI, search and data keys, or ours with a monthly allowance. AI usage must count every AI call, not only qualification runs. The caps already in `server/api-usage.ts` become per workspace.
4. **Platform administration (Innovista only).** Create, suspend and export a customer workspace. See health and usage across customers. No access to a customer's leads without a logged support grant.
5. **Data and compliance per customer.**
   - Export everything and delete everything.
   - A data-processing agreement.
   - Opt-outs and suppression handled per customer.
   - Each customer sends from their own domains: never ours, never shared.
   - WhatsApp and calling rules apply per customer, by country.
6. **Plans and billing.**
   - Plans are set by seats, mailboxes and monthly company screenings or AI allowance.
   - Billing is manual (invoice) at first. Add a payment provider only once there are more customers than we can invoice by hand.
7. **Shared workspaces (later).**
   - Add an `organization` layer above projects, accounts, settings, mailboxes, suppression lists and usage.
   - Every query is scoped to the organization, the same way it is scoped to the project today.
   - Isolation tests prove that one company can never read another's data.

**Gate:** Innovista hits its own target (2–3 interested companies a day) with IMT, so the first customer case study is real.

## 6. What this adds to the growth strategy

- **A sixth offer: "IMT Lead Engine"**, for all lanes and especially Lane 2 (UAE SMEs and new RAKEZ companies) and Lane 3 (agencies).
  - **Self-serve:** a monthly subscription per workspace.
  - **Managed:** IMT plus the Growth Desk, so our person runs their outreach.
  - Prices are for Sageer to set against hosting, AI and support cost.
- **Proof first.** The case study is "how Innovista went from zero to N interested companies a day with IMT". The AI Lead Audit can end with an IMT demo.
- **Sell only after the Phase 6 gate.** The 90-day plan stays focused on Innovista's own pipeline. Customer number one starts when the gate is passed.

## 7. Risks and notes

- **Layout before features.** Phase 1's layout pass is what stops each new feature from becoming another tab. Doing it later costs more, because every phase adds screens.
- **Sending.** Several mailboxes and daily caps are a deliverability feature, not a volume switch. The strategy's warm-up (2–3 weeks) still has to happen outside the app before caps rise.
- **Compliance.** WhatsApp opt-in, UAE calling rules (TDRA, 9 am – 6 pm) and PDPL / UK / EU rules need an advisor before Phase 4 sending and any scaling of calls (QC flag 3).
- **Data volume.** Screening about 24,000 companies a month to reach 2,000 contacts will put load on research and qualification. Check the AI and search caps in Settings → Data & AI before Phase 2.
- **Multi-company risk.** Shared workspaces would change every query, because everything is currently scoped by project only. Doing it too early would slow Phases 1–5. That is why the plan starts with one install per customer and treats shared workspaces as a later, separate project with its own isolation tests.
- **The rename touches live links.** The extension's allowed origin, links in emails already sent, unsubscribe tokens and the Jenkins and Docker names all carry today's name. Rename them behind redirects, in one release, after team-access merges.
- **This document** holds no prices or client names beyond what the strategy already states. The strategy itself contains client names and prices, so keep it out of outside tools.
