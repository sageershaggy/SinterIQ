# IMT Phase 1 Team Guide

> **Menu change, December 2026:** the project pages are now grouped as **Daily work**, **Find companies**, **Outreach**, **Checks and answers** and **Reports and setup** for Managers and BDAs, and **Daily work** and **More** for Sales. Where this guide describes the older menu, use the [guide book](../imt-guide-book.md#left-navigation-rail).

## Build 33 guide for evidence and human decisions

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

Use a source-backed rule set to distinguish a possible buyer from a poor match. Open Profile for Company DNA, then Qualification. The seven arrows track Find, Assign, Check, Brand, Contact, Handoff and Sales. Assigned is the company stage while Check is the task. Company details & actions expands the other controls.

Use separate Manager, BDA and Sales profiles. Check for two completed arrows, a highlighted Check and three choices. At desktop width the score and all choices should be visible together. On phones scroll the path sideways. Recheck the server refusal for Sales and the Manager-only reopen action in a disposable environment.

### Recorded exercise

**01 · 00:00 · Manager · Create a clean project**

Sign in as Manager. Select Create your first project, enter QC Dealer Applications, use https://innovistadigi.com/ and paste the research objective from Training.txt. Select Create project.

Expected result — Today opens with an empty project. Use a unique suffix if another reviewer is working. Never reuse someone else’s project.

**02 · 00:09 · Manager · Give the team access**

In Settings, open Projects on the Sandbox BDA row. Select your project and Save project access. Repeat for Sandbox Sales. Keep any other assignments intact. Open Training in the sidebar.

Expected result — Both people can open this project after refreshing. Neither account needs a role change.

**03 · 00:19 · Manager · Give the rules a source**

Choose Write notes. Title the note Dealer onboarding. Paste the objective and select Add notes. Choose Add website, verify https://innovistadigi.com/ and select Capture website.

Expected result — The source library contains a note and a website. If capture fails, record the error and stop before publishing.

**04 · 00:31 · Manager · Publish the standard**

Paste the four Training.txt blocks into the corresponding fields. Leave Open questions empty. Save draft, review the two exclusions, then select Publish version 1 and confirm. Publishing may use a paid AI call.

Expected result — The header says Published and shows v1. Refresh before retrying if another person changed the draft.

**05 · 00:41 · Manager · Import only two rows**

Upload Companies.csv. Enter QC dealer sample under Which database is this from? Keep Database and No lane. Select Sandbox BDA. Leave quick screening off. Choose Add 2 companies. Leave the confirmation open until step 18.

Expected result — Two new companies go to the BDA. Stop if duplicates appear. Leave Qualify imported leads alone so the BDA can review each case.

**06 · 00:53 · BDA · Read the company DNA**

Refresh the BDA session. Open Companies, select Fowler Waterproofing Supply and choose Run the DNA check on Profile. Review the answers and the number of pages read.

Expected result — The recorded run answered five of five questions. Site content can change. Email and phone stay locked.

**07 · 01:02 · BDA · Read the arrows and score**

Select Run AI qualification and wait for completion. Open Qualification. Compare Supports, Against and Unknown. Read the score beside the training version and threshold.

Expected result — Find and Assign have checkmarks. Check is current. Assigned is the saved stage. Only a person can approve outreach.

**08 · 01:11 · BDA · Ask for missing proof**

Open Review supporting evidence. Return to Your decision. Choose Needs research. Enter “Confirm whether a business credit application can be submitted online.” Select Save research note and return to Companies.

Expected result — The save button needs an explanation. The company remains Assigned and locked. Its score stays unchanged.

**09 · 01:20 · BDA · Confirm the human decision**

Use the standalone Needs research queue button. Open Fowler and return to Qualification. Read the research note. Choose Prepare qualification. Replace the draft with the approval note from Training.txt. Select Mark as qualified.

Expected result — The stage changes to Qualified and Outreach opens. If your evidence differs, keep the case in research and record the difference.

**12 · 01:48 · BDA · Hand off with context**

Select Give to Sales. Check that an empty note blocks submission. Paste the simulation handoff from Training.txt. Choose Give to Sales again.

Expected result — Replied appears because of the handoff. This example contains no real customer reply. The New queue in Sales now has one item.

**13 · 01:57 · Sales · Take responsibility**

Refresh the separate Sales browser. Open Sales leads and select Take on Fowler in New. No other tester should take this example at the same time.

Expected result — New empties and Call to schedule shows one item. Sales has no qualification controls.

**14 · 02:06 · Sales · Book a practice call**

Choose Call to schedule and Schedule call. Pick the first available suggested slot in the displayed timezone. Select Phone and Book the call. Open Call booked and choose Call result.

Expected result — Fowler appears once in Call booked. If slots have changed, use the first available slot and record the local time.

**15 · 02:15 · Sales · Move to the offer queue**

Select Send an offer. Enter “QC simulation only. No call was made.” Select Save result. Open Offer waiting and choose Won to inspect the deal form.

Expected result — The company moves through Proposal. The deal still needs a plan and amount before it can be saved.

**17 · 02:33 · BDA · Reject a convincing mismatch**

Return to Companies. Exit research queue if active. Open Make and run AI qualification. Open Qualification, choose Draft reason and Wrong use case. Paste the mismatch note. Select Mark as not a fit and return to Companies.

Expected result — The recorded score was 0. Not a fit blocks outreach. If AI differs, review the evidence and explain any override. Only a Manager may reopen.

**25 · 03:51 · Manager · Reconcile both outcomes**

Open Today. Check the project name and the totals for Won and Not a fit. Save your QC evidence outside IMT before the cleanup step.

Expected result — One Won and one Not a fit in this project. Counts describe a simulated journey. Do not count them as real sales.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Rehearsal inputs

The attached team kit has a separate Companies.csv for the two public websites. Recreate it from the rows below if needed. Leave personal fields blank. Live AI checks can incur charges.

    name,website,country,city,industry,employee_count,contact_name,contact_role,contact_email,contact_phone,notes
    Fowler Waterproofing Supply,https://www.fowlersupply.com/,United States,,Building materials distribution,,,,,,Business credit applications by email or web form. Public source https://www.fowlersupply.com/credit-application
    Make,https://www.make.com/,,,Automation software,,,,,,Provides a visual automation platform. Public source https://www.make.com/en

    QC Dealer Applications
    Business website
    https://innovistadigi.com/

    Research objective, training note and Business context & ideal customer
    Find distributors that accept dealer or business credit applications by email or online forms. Exclude automation vendors and consumer claims.

    Note title
    Dealer onboarding

    Qualification criteria (one per line)
    The company distributes building materials or waterproofing supplies.
    Its website offers a business credit application.
    Applicants can submit the credit application by email or online.

    Exclusions (one per line)
    The company sells workflow automation software.
    The only documented intake is for consumer insurance claims.

    Service categories
    Application automation: Route credit forms to the right reviewer and flag missing documents.

    Open questions
    Leave this field blank.

    Database name
    QC dealer sample

    Research note
    Confirm whether a business credit application can be submitted online.

    Approval note (only when the sources support it)
    Fowler offers a business credit application by email or online form. Both routes fit the project.

    Handoff note
    QC simulation only. Discuss routing of business credit forms. Do not contact this company.

    Call result note
    QC simulation only. No call was made.

    Mismatch note (only when the sources support it)
    Make provides workflow automation software. This campaign serves distributors processing credit forms.

    Campaign name
    QC Dealer Enquiries

## Detailed reference

[Open IMT Sandbox](https://imt.sb.zengineeringapp.com). After signing in, choose **Testing guides** in the account menu. Find **View as** at the top right as Manager. The company tabs are **Profile**, **Outreach**, **Qualification** and **Activity**. Company DNA is under **Profile**. Older screenshots in the team guide show build 10 (`3c5a236`).

**13 December 2026, Sandbox build 15** (`df3cda2`). Manager, BDA and Sales exercised all seven steps in a separate QA project. Both live AI checks left contacts locked. The BDA unlocked one company by qualifying it. One fictional company reached Sales through a simulated call, then a booked call, an offer and a lost deal. Editing the second company invalidated its earlier check. No email or real call went out. First-send brand locking and human sign-off are still pending.

The [full QA report](qa-report.md) is in the repository only. For live checks, use a test project with a provider key and published training. Use only fictional data and a test mailbox that captures all mail without external delivery. Never send email or place real calls to the CSV contacts. Keep credentials and personal information out of notes and screenshots.

---

## What is new in Phase 1

Phase 1 brings the seven-step process online end to end for all three roles — **Find**, **Assign**, **Check**, **Choose brand**, **Contact**, **Give to Sales**, and **Call and offer** — so no email or call goes out before a company is checked and qualified:

1. **Three roles with clear labels (1.1):** Every account is a **Manager**, a **BDA**, or **Sales**. Sales sees only the screens and actions needed for Step 7 (and can add a single company or inquiry). The server blocks Sales from outreach, checks, assignment, and workspace settings.
2. **One stage per company (1.2):** Every company shows one stage (`New`, `Assigned`, `Qualified`, `Not a fit`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Won`, `Lost`, `Later`) with an append-only history. Assigning, sending an email, logging a call, and receiving a reply move the stage forward automatically as `IMT (automatic)`. **Qualified** and **Not a fit** are always a person's decision — an AI check never opens contact on its own.
3. **Qualified gate on the server (1.3):** While a company is at **New**, **Assigned**, or **Not a fit**, email and phone are hidden (`Email and phone open when the company is qualified`) and the server refuses sending emails, logging calls, or enrolling sequences.
4. **Step 1 — Add companies (1.4):** Click **Add companies** to **Upload a database** (with a required list name, duplicate detection, and `Missing` chips for missing person, email, or phone), **Add an inquiry** (Phone call, Email, or By hand with a required phone or email and a `What they want` comment), **Add one company**, or **Find online**. Every company records how it came in (`Came in: Database · <name>` or `Came in: Inquiry · <way>`).
5. **Step 2 — Assign and Share evenly (1.5):** The Manager sees **No person yet** with **Assign all `<n>`**, **Share evenly** (splits oldest first to the active BDA with the fewest companies waiting for a check, ties by name), single-person assignment, or **Decide later**. A BDA can click **Take it** on an unassigned company or release one they own.
6. **Check the company.** The owner or Manager reviews the current check and selects Qualify, Not a fit or Needs research. See the decision steps below.
7. **Step 4 — Brands (1.7):** Managers manage **Brands** in **Settings** (name, services, colour, order, archive — never deleted). After the check, the company's **Brand** panel suggests a brand and lets the owning BDA or Manager switch until the first email attempt locks it (`Brand is fixed after the first email, so replies stay in one thread.`).
8. **Step 6 — Give to Sales (1.8):** When a company replies positively or shows interest on a call, the owning BDA (or Manager) opens **Give `<company>` to Sales**, chooses **Anyone in Sales** or a named Sales member, writes **What they want**, and hands it over. The stage becomes **Replied**, queued sequences stop, and the **With Sales** record appears on the company page.
9. **Step 7 — Sales leads and deals (1.9):** Sales and Managers work from **Sales leads** with six tabs (**New**, **Call to schedule**, **Call booked**, **Offer waiting**, **Later**, **Won or lost**), working-hours waiting chips (`Waiting 1h 30m`, `Over 2 working hours`), first-come-first-served **Take**, calling-hours **Schedule call**, **Call result** (logging to `Calls`), **Deal** recording, and **Later** dates that return automatically on their date.
10. **Today per role (1.10):** Every role opens IMT on **Today**, with role-specific counts, queues, the **Interested companies today** hero band, and — for the Manager — **Business development today** and **Sales today** tables linked to **Team activity**.
11. **Company page header — "Step n of 7" and one next action (1.11):** Every company page shows a status banner (`Step 2 of 7: Assign` through `Step 7 of 7: Call and offer`, or `Finished`) and one primary button for your role's next action (or a status chip naming who has it).
12. **Manager "View as" (1.12):** At the **top right** of the top bar, Managers have **View as** (`Manager | BDA | Sales`) to inspect IMT exactly as a BDA or Sales person sees it — strictly read-only and recorded in the audit log.
13. **Company DNA and the company tabs (1.13–1.14 & build 15 Phase 3 tabs):** Checking a company stores its website pages (HTML and clean text) and internal notes with dates, then answers the DNA questions using quoted, verified evidence from stored sources only (or `Not found in what we have`). On build 15, company pages use the four Phase 3 tabs — **Profile** (opens first and holds Company DNA, **See sources**, and the **LinkedIn not added yet** nudge; legacy `/dna` and `/overview` links land here), **Outreach**, **Qualification**, and **Activity**. Managers edit **DNA questions** in **Settings**.
14. **New IMT app shell, per-role navigation, and visual style (1.16–1.17):** **Today** is home, **Projects** is the project library, the project picker sits in the left sidebar above each role's exact menu, older pages sit neatly under **More**, and the interface uses the Mineral & saffron palette, self-hosted **Schibsted Grotesk** and **IBM Plex Sans** fonts, and **Light / Dark / System** theme switching in the account menu.

---

## Navigation at a glance

- **Home page:** **Today** (`IMT — Today`) for every role.
- **Workspace items (top of left sidebar, all roles):** **Today** · **Projects** · **Settings**.
- **Project picker:** Directly below the workspace divider in the left sidebar. Switching projects keeps your current page if your role can open it, or opens your first project page.
- **Project items by role (exact order):**
  - **Manager:** **Companies** · **Campaigns** · **Signals** · **Pipeline** · **Sequences** · **Inbox** *(waiting replies badge)* · **Calls** *(calls due badge)* · **Sales leads** *(new badge)* · **Training**
  - **BDA:** **Companies** · **Campaigns** · **Signals** · **Pipeline** · **Sequences** · **Inbox** *(waiting replies badge)* · **Calls** *(calls due badge)* · **Training**
  - **Sales:** **Sales leads** *(new badge)* · **Calls** *(calls due badge)* · **Companies** · **Pipeline**
- **More (collapsed at bottom of project items):**
  - **Manager:** **Overview** · **Review queue** *(badge)* · **Mailbox** · **Research log**
  - **BDA:** **Overview** · **Review queue** *(badge)* · **Research log**
  - **Sales:** **Overview** · **Campaigns**
- **Bottom left of sidebar:** **Search or jump to…** (`Ctrl K` / `⌘ K`) and your account card (opens **Light / Dark / System** theme selector, **Testing guides** (`/api/guides`, authenticated users only), **Settings**, and **Sign out**).
- **Top bar (top right):** Analysis indicator (Manager and BDA), Notifications, **View as** switch (**Manager only**, `Manager | BDA | Sales`), and the Account menu.
- **Company page tabs (build 15):** **Profile** (default tab — Company DNA and sources; legacy `/dna` and `/overview` land here) · **Outreach** (Email, Sequences, Calls) · **Qualification** (Check & Qualify, reasoning, evidence, history, feedback) · **Activity** (comments and stage history).

---

## Manager guide

The **View as** switch sits at the **top right** of the top bar. Choose **BDA** or **Sales** (and pick a person if there is more than one) to open a read-only view.

![Manager View as switch at top right of the top bar](img/manager-switcher.png)

### What you see in Phase 1

- **Top bar:** Breadcrumb (`IMT / <Project> / <Page>`), analysis status, notifications, **View as** (`Manager | BDA | Sales`) at the **top right**, and account menu.
- **Left sidebar:** **Today**, **Projects**, **Settings**, project picker, **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Sales leads**, **Training**, plus **More** (**Overview**, **Review queue**, **Mailbox**, **Research log**).
- **Today:** Stage strip (`New` to `Not a fit`), **Interested companies today** hero band, **No person yet** panel with **Assign all `<n>`**, **Business development today** table, and **Sales today** table.
- **Settings:** Team accounts and project assignments, **Team activity**, **Workspace administration**, **Mailboxes**, **AI provider**, **Brands**, **DNA questions**, **Qualification** (`Qualifying score`), **Working hours**, and account password settings.

### Find buyers for a service

Open **Companies** and choose **Add companies**, then **Find online**. In **Find service buyers (Tavily)**, open **Services to sell** and tick one or more services from this project's published training. Select **Other** to type a requirement, on its own or alongside the published services. Click **Done**. If there are no published services, you can use **Other** or search by niche.

Add a buyer niche such as `freight forwarders` and enter up to six locations separated by semicolons. The niche is optional. For workflow automation, try `insurance` to look for claim forms and email handoffs. Select **Look for requests for proposals** to search for invitations to bid on published services. The **Other** field keeps your wording.

Publishing training with services and a configured AI model starts one paid AI call to create search templates for all published services. The team shares those templates until the next publication. Draft changes do not replace them. If the version has no templates, **Create templates & preview** generates them. A failed generation can be retried. **Preview searches** reuses saved templates for any location, matching your niche to the suggested industries. When none match, the preview labels the standard search used for that niche. Other uses standard search. Review the wording, rationale and credit count, untick unwanted queries and choose **Search companies**. Each preview covers up to 12 queries and expires after 15 minutes. Refreshing it costs nothing. Tavily searches and optional AI screening are billed separately. Check company locations during research.

Turn off AI planning for standard searches. Standard search combines services into one search per location. **Search each service separately** runs focused searches at one Tavily credit per distinct query, up to 12 queries total. Check the preview before clicking **Search companies**. Results are ranked by buyer signals and location clues before duplicates are removed. The results limit still applies per zone.

With AI configured and training published, **AI buyer screening** checks up to 20 new companies and rechecks proposed buyers against quoted evidence. Only likely buyers are preselected. Use **Review** to inspect unclear matches or failed checks. A form, location keyword or launch announcement alone cannot confirm buying intent. Verify each lead during qualification before outreach.

The separate **Website Design** mode uses Google Places and searches by business type for companies without a website or with a weak site.

### Make room for the Companies table

Use **Collapse navigation** beside the breadcrumb to hide the desktop sidebar. **Expand navigation** brings it back. This browser remembers the choice. On a phone, use the menu button.

### Delete a company

A Manager or BDA can open **Companies**, tick a row and choose **Delete selected** beside the selection count. The trash icon in the Actions column and **Delete company** on the company page open the same confirmation. Check the company names and project before confirming. **Cancel** leaves the records unchanged. Deletion is permanent. Archive a company to hide it reversibly. Sales and read-only View as sessions cannot delete companies.

![Manager project workspace showing Today, sidebar navigation, and team tables](img/manager-project.png)

### Daily routine

1. Open **Today** in your project. Scan the stage strip and the **Interested companies today** band (`<n> of 3 · <m> this month`).
2. Clear **No person yet**: click **Assign all `<n>`** and choose **Share evenly** (or assign individually) so no new company waits without a BDA.
3. Check **Business development today** (`Emails`, `Calls`, `Checked`, `To check`, `Given to Sales`) and **Sales today** (`Calls made`, `To schedule`, `Booked`, `Offers`, `Won`). Click any person's name to drill straight into **Team activity** for today, or click any count to open the matching filtered list.
4. Click **Reports and setup → Overview** once a week to review **Not a fit this week** and click **Reopen** if a company should be checked again.
5. Check **Sales leads → New** (via the **N leads waiting** link on **Today**) to confirm no company waits past `Over 2 working hours`.
6. Use **View as** at the **top right** whenever you want to inspect a BDA's or Sales person's queues without changing anything.

### Step-by-step jobs

#### 1. Invite team members and set roles

1. Open **Settings** from the left sidebar.
2. In the team section, click to invite a person and pick their role:
   - **Manager** — `Sees every project and person. Assigns, sets up mailboxes and brands.`
   - **BDA** — `Checks companies, chooses the brand and contacts them.`
   - **Sales** — `Takes companies that replied, calls them and records the deal.`
3. For **BDA** and **Sales** accounts, select the projects they may reach. (Managers reach every project.)
4. To change someone's role later, use the role select on their row. Changing a BDA to Sales automatically releases their assigned companies back to **No person yet**; changing a Sales person away from Sales releases their open Sales leads to **New** and cancels their open booked calls.

#### 2. Add companies (upload a database, inquiry, or single company)

1. From **Today** or **Companies**, click **Add companies** and choose:
   - **Upload a database** (`A list with email and phone`):
     1. Select your CSV file.
     2. Fill in **Which database is this from?** (required; previous list names appear as suggestions).
     3. Review the preview table: `Missing` chips mark missing Person, Email, or Phone; existing companies read `Already in IMT` with their current stage; duplicates inside the same file read `Same as row <n>`. The summary shows counts like `11 new companies, 1 already here, 1 without a phone number.`
     4. Under **Who checks these companies?**, pick **Share evenly**, a named BDA (each card shows `<n> waiting for a check now`), or **Decide later** (`Goes to the "No person yet" list`).
     5. Click **Add `<n>` companies**. Assigned companies start at stage **Assigned**; unassigned ones start at **New**.
   - **Add an inquiry** (`Phone call, email or by hand`):
     1. Choose **Phone call** (`They called us`), **Email** (`They wrote to us`), or **By hand** (`A referral, a card, an event`).
     2. Enter **Company** and at least one of **Phone** or **Email**, plus optional Person, City, Website, and **What they want** (saved as the first comment on the company).
     3. Under **Who checks it?**, pick a BDA or **Decide later**, then save.
   - **Add one company** or **Find online** for single manual entries or web discovery.

#### 3. Assign new companies

1. Open **Today** and look at **No person yet** (or open **Companies**, filter by **No person yet**, select rows, and click **Assign**).
2. Click **Assign all `<n>`** (or **Assign** on a single company).
3. Choose:
   - **Share evenly** (shown when more than one company is selected) — gives companies oldest first to the active BDA on the project with the fewest `Assigned` companies waiting for a check (ties by name). Managers and Sales are never included in the share.
   - A specific **BDA** card (`<n> waiting for a check now`).
   - **Decide later** (`Goes to the "No person yet" list`).
4. Click **Assign**. A toast confirms the split (for example `<BDA 1>: 3, <BDA 2>: 2`) and each assigned company moves from **New** to **Assigned**.

#### 4. Set the Qualifying score, review Not a fit this week, and Reopen

1. Open **Settings** and scroll to **Qualification**.
2. Set **Qualifying score** (1 to 100, default 60) and select **Save**. The threshold guides review. To disagree with an AI recommendation, add a reason.
3. To review rejections, open **Reports and setup → Overview** inside a project and check **Not a fit this week**.
4. Click **Reopen** on any row to move it back to **Assigned** (if it has an owner) or **New** (if unowned), or click **Reopen** directly in the company page header.

#### 5. Manage Brands, DNA questions, and Working hours

1. **Brands** (**Settings → Brands**):
   - Review the active brands (`Innovista Digital` and `Second brand` by default).
   - Edit **Brand name** and click **Save name**, add or remove **Services** chips (matching your project training categories), change **Colour**, reorder with up/down arrows, click **Add a brand**, or **Archive brand** (at least one active brand must remain; archived brands stay on existing companies).
2. **DNA questions** (**Settings → DNA questions**):
   - Reword or turn off any of the 5 built-in questions (**Who are they?**, **How do they sell?**, **What is weak?**, **What changed recently?**, **What should we offer?**) — built-in questions cannot be deleted.
   - Add up to 10 custom questions (`15` active questions maximum per project), choose whether each applies to **All projects** or one specific project, drag or use arrows to reorder, or delete custom questions.
3. **Working hours** (**Settings → Working hours**):
   - Choose working **Days** (default Monday–Friday), **Start** (`09:00`), **End** (`18:00`), **Time zone** (default `Asia/Dubai`), and **Sales answers within** minutes (default `120`), then save. Calls can only be booked inside these hours, and the Sales waiting chip counts only working hours.

#### 6. Use "View as" (read-only)

1. Click **BDA** or **Sales** in the **View as** switch at the **top right** of the top bar (or open the Account menu and pick a person under **View as**).
2. If there is more than one active person in that role, pick the person from the menu.
3. A top status bar appears: `Viewing as <name>, <Role>. Read-only.` with a **Back to my view** button.
4. The sidebar, project list, **Today**, **Calls**, **Sales leads**, and **Companies** filters switch to that person's view. Every write button is disabled (`Read-only while viewing as someone else`) and the server refuses any write request while active.
5. Click **Back to my view** (or click **Manager** in the top-right switch) when done. Both starting and ending are recorded in the audit log.

---

## BDA guide

![BDA project workspace showing sidebar navigation and Today](img/bda-project.png)

### What you see in Phase 1

- **Left sidebar:** **Today**, **Projects**, **Settings**, project picker, **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Training**, plus **More** (**Overview**, **Review queue**, **Research log**). You do not see **Sales leads** or **Mailbox**.
- **Today:** Four day cells (**Emails today**, **Calls today**, **Companies checked**, **Ready for first email**), the **Interested companies today** band, and **My tasks** with up to three groups:
  - **Interested: give to Sales** (your `Replied` / `Audit sent` companies not handed off yet)
  - **Check these companies** (your `Assigned` companies, oldest first)
  - **Ready for first email** (your `Qualified` companies waiting for Step 5)
- **Company page (four tabs on build 15: Profile, Outreach, Qualification, Activity):**
  - **Header banner:** `Step n of 7: …` with one primary button matching your next action (or a status chip if another BDA or Sales has it).
  - **Profile tab (opens first, holds Company DNA):** The top of Profile shows how many questions have evidence and which sources the last analysis used. **Go to qualification** jumps to the check panel. The sample CSV uses reserved example addresses. For a website test, use a separate lead with its own real site. To correct an address, choose **Edit website**, save the change and select **Run again**. The original analysis stays visible until the next run completes.
  - **DNA answers** One card per active DNA question with quoted evidence chips, **See sources**, and a **LinkedIn not added yet** nudge if a profile link has not been captured yet.
  - **Qualification** shows the current recommendation beside **Your decision**. Use **Review supporting evidence** and **Decision history** to inspect the record.
  - **Brand panel:** Suggested brand with match score and **Use this brand** until the first email locks it.
  - **Contact card & Outreach tab:** Email and phone stay locked (`Email and phone open when the company is qualified`) until you mark the company **Qualified**.

### Daily routine

1. Open **Today**. Check **Interested: give to Sales** first so no warm prospect waits.
2. Work through **Check these companies**: open each company, run **Check the company**, read the **DNA** cards and score, and mark it **Qualified** or **Not a fit**.
3. If the company has a LinkedIn link and shows **LinkedIn not added yet**, open the company's LinkedIn page and use **Save to company DNA** in the IMT Chrome extension (company pages only — never personal `/in/` profiles), then click **Run again**.
4. Work through **Ready for first email**: confirm the **Brand**, send the first email (or log calls), and follow up until the prospect replies or shows interest.
5. When a company says yes by email or phone, click **Give to Sales**, write **What they want**, and hand it off.

### Step-by-step jobs

#### 1. Add a company or take an unassigned one

1. From **Companies**, click **Add companies** to **Upload a database** (assign the rows to a BDA, share evenly or choose Decide later), **Add an inquiry** (you can assign it to **Me** or **Decide later**), **Add one company**, or **Find online**.
2. To claim an unowned company in **Companies** (filter **No person yet**), open it and click **Take it**. You see `You have <company> now. Next: check it.` and the stage moves to **Assigned**.
3. To give back a company you own, release the assignment from the company header. It returns to **No person yet**.

#### 2. Check the company and read its DNA

1. Open one of your **Assigned** companies. The banner reads `Step 3 of 7: Check` and the primary button is **Check the company**.
2. Click **Check the company** (or click **Run the DNA check** on the **Profile** / DNA section).
   - IMT collects the company's website pages (stored with dates) and internal notes, answers each DNA question with verified quotes, and scores the company against the project's published training (reusing the stored pages without fetching them twice).
3. On the **Profile** tab (Company DNA):
   - Read the top summary (`Based on <n> pages and <m> notes · checked <date>`) and click **See sources** to inspect every stored source.
   - Read each question card. Click any source chip (`<page title> · <date>`) to read the exact quote and open the page link. Questions with no verified quote show `Not found in what we have`.
   - If **LinkedIn not added yet** appears, click **Open LinkedIn page**, save the company page using **Save to company DNA** in the IMT Chrome extension, and click **Run again**.

**If the AI returns an incomplete answer**, IMT asks for one correction using the same research. This extra model call may incur a charge. A second failure leaves any earlier qualification intact and shows up to three problems. For example, `criteria[2].outcome` means the second criterion has a missing or invalid outcome. Research already saved remains available. If this repeats, share the field names and the lead link with a Manager. Avoid repeated manual attempts.

#### 3. Make and record a decision

1. Open **Qualification** on a current check. Read **Supports**, **Against** and **Unknown**. A score never unlocks contact details.
2. **Qualify** opens outreach only after **Mark as qualified** or **Qualify anyway**. **Prepare qualification** fills an editable note. Explain any override.
3. **Not a fit** requires a reason. Use **Draft reason**, review the suggested text, choose a category such as **Wrong use case** and select **Mark as not a fit**. Other requires a comment. Only a Manager may reopen.
4. **Needs research** requires a comment. Select **Save research note**. The standalone **Needs research** button on Companies opens human requests. The similarly named count tile shows AI uncertainty. Choose **Exit research queue** to restore the list.
5. Open **Decision history** to review who decided and why. Review conflicting bulk choices individually.

#### 4. Choose the brand and contact the company

1. Once a company is **Qualified**, the banner reads `Step 4 of 7: Choose the brand`.
2. Open the **Brand** panel (`Match out of 100`). Review each brand's score and the **Suggested** badge.
3. Keep the suggested brand or click **Use this brand** on another brand (`Emails go out as <brand>`).
4. Click **Send first email** (or open **Calls** to log a call).
   - The first email attempt locks the company's brand (`Brand is fixed after the first email, so replies stay in one thread.`).
   - Sending an email or logging a call moves the stage automatically to **Contacted** (`IMT (automatic)`).

#### 5. Give to Sales

1. When a prospect replies positively or says they are interested on a call, click **Give to Sales** (from the company header, **Today → Interested: give to Sales**, an interested call, or a matched reply).
2. In **Give `<company>` to Sales**:
   - Leave **Anyone in Sales** selected (`The first free person takes it`) or choose a named Sales person (`<n> open leads`).
   - Write or review **What they want** (required; pre-filled from the reply or call note; `Sales reads this before the call.`).
3. Click **Give to Sales**. The stage moves to **Replied**, queued email sequences stop, Sales is notified, and the **With Sales** panel appears on the company page.

#### 6. Edit and publish Training rules (D13)

1. Open **Training** in any project assigned to you.
2. Both **Managers** and **assigned BDAs** can edit training drafts and publish training versions so checks stay up to date. (Only Managers can approve suggested rules in batches, view impact estimates, or start project-wide requalification.)

---

## Sales guide

![Sales project workspace showing Sales sidebar navigation and Today](img/sales-project.png)

### What you see in Phase 1

- **Left sidebar:** **Today**, **Projects**, **Settings**, project picker, **Sales leads** *(new badge)*, **Calls** *(calls due badge)*, **Companies**, and **Pipeline**, plus **More** (**Overview**, **Campaigns**). Outreach, Sequences, Inbox, Signals, Training, and Mailbox are hidden because Sales does not send cold outreach or run checks.
- **Today:** Four day cells (**New leads**, **Calls to schedule**, **Calls due today**, **Offers waiting**) and four matching action blocks (`New leads: take one`, `Calls today`, `Calls to schedule`, `Offers waiting for an answer`), plus the **All Sales leads** button.
- **Sales leads:** Six tabs with live counts — **New**, **Call to schedule**, **Call booked**, **Offer waiting**, **Later**, and **Won or lost** — plus **All of Sales** / **Mine** pills.

![Sales leads page showing the six workflow tabs and view pills](img/sales-sales.png)

### Daily routine

1. Open **Today** (or **Sales leads → New**). Watch the waiting chip (`Waiting 1h 30m` turns warning style at 75% of the target and `Over 2 working hours` when overdue).
2. Click **Take** on a waiting lead you can call promptly.
3. Work **Calls today** (calls already booked for today): read the company's **Profile** tab and **With Sales** note before calling, then record **Call result**.
4. Work **Calls to schedule**: click **Schedule call** and pick a slot inside working hours.
5. Check **Offers waiting** (`Offer waiting` tab) and mark **Won**, **Lost**, or **Later** as prospects decide.

### Step-by-step jobs

#### 1. Take a new lead

1. Open **Sales leads → New** (or **Today → New leads: take one**).
2. Click **Take** on an unowned row. Taking is first come, first served:
   - If you get it, you see `You have <company>. Next: schedule the call.` and the company moves to **Call to schedule**.
   - If another Sales person clicked **Take** first, IMT tells you who took it (`<name> took this company first.`) and refreshes the list.

#### 2. Read DNA, With Sales, and contact details before calling

1. Click any company name to open its page.
2. The page opens on **Profile** (holding Company DNA) so you can read **Who are they?**, **How do they sell?**, **What is weak?**, **What changed recently?**, and **What should we offer?** with quoted sources.
3. Check the **With Sales** / **Sales** panel for **What they want** and who gave it to you, plus the contact's phone and email (open because the company is past Qualified).

#### 3. Schedule or move a call

1. Click **Schedule call** on a company in **New**, **Call to schedule**, or **Later** (or **Move call** on **Call booked**).
2. In **Schedule a call with `<company>`**:
   - Pick one of the next five free half-hour slots under **When (`<zone>` time)** or enter **Other time** inside working hours (default `09:00` to `18:00`, Monday–Friday Dubai time).
   - Choose **How**: **Phone** or **Video meeting**.
3. Click **Book the call**. The stage moves to **Call booked** and the toast confirms `Call booked: <slot>`. Only one open booked call exists per company; moving a call marks the previous slot `Moved`.

#### 4. Record the Call result

1. After a booked call, click **Call result** (on **Sales leads → Call booked**, **Today → Calls today**, or the company header).
2. In **Result of the call with `<company>`**, choose **What happened** and add a short **Note**:
   - **Send an offer** → moves stage to **Proposal** (appears in **Offer waiting**).
   - **Won** → opens the deal fields right inside the dialog; requires **Plan** and **Monthly value** (plus optional **Setup fee**, **Minimum term (months)**, and **Currency**); moves stage to **Won**.
   - **Lost** → requires **Reason** (for example `Budget freeze, in-house hire, timing`); moves stage to **Lost**.
   - **Later** → requires a future date; moves stage to **Later**. On that date, the company returns automatically to your **Call to schedule** tab (or to **New** for anyone in Sales if the owner has left).
   - **No answer** → requires a **Next try** slot inside working hours; keeps stage at **Call booked** with the new slot.
3. Click **Save result**. Every call result writes an entry to **Calls** without changing the company's qualification score or revision.

#### 5. Update a Deal or set Later from Offer waiting

1. On **Offer waiting**, click **Won**, **Lost**, or **Later** (or click **Won, lost or later** in the company header).
2. On **Won or lost**, click **Open deal** to view or edit the saved deal (plan, setup fee, monthly value, minimum term, currency, outcome, or lost reason).
3. You may also move a company at **Replied** or later to **Proposal** by hand on the stage selector, and add comments on any company in your assigned projects.

#### 6. Add a new company or inquiry

1. Open **Companies** and click **Add companies → Add an inquiry** (or **Add one company**).
2. Enter the details and save. Because Sales does not assign BDA owners, the new company starts in **New** under **No person yet** for a Manager or BDA to pick up and check.

---

## What you cannot do, and why

The server enforces every rule below — even if someone tries to call an API route directly:

| Rule | Who it applies to | Why the server enforces it |
|---|---|---|
| **No email, call, or contact email/phone before Qualified** | Everyone (including Managers) | Companies at `New`, `Assigned`, or `Not a fit` blank contact email and phone (`contact_locked`) and refuse sends, calls, and sequences with `Check and qualify this company first.` (or `This company was marked not a fit.`). Editing a locked company never erases a hidden email or phone. |
| **AI checks never qualify a company automatically** | Everyone | An AI run calculates the score and DNA, but only a person clicking **Mark as qualified** / **Qualify anyway** (or recording a human decision) moves a company to **Qualified** and opens the gate. |
| **No setting Won, Lost, Call booked, or Later on the general stage menu** | Everyone (including Managers) | Those stages must carry their deal, lost reason, booked call, or return date, so the general stage route refuses them (`Record the deal in Sales leads.`, `Book the call in Sales leads.`, `Use Later in Sales leads, with a date.`). |
| **Sales cannot send outreach, upload lists, run checks, assign, or open Training** | Sales | Sales is deny-by-default on project routes (`403 Sales cannot do this.`), checked before reading the project so unassigned projects cannot be probed. Sales cannot hold `leads.assigned_to`. |
| **BDA cannot open Sales leads, take/schedule Sales calls, or manage workspace settings** | BDA | Sales leads routes answer `403 Sales or Manager access required.`; workspace settings (team, brands, DNA questions, qualifying score, working hours) and `Not a fit this week` / `Reopen` are Manager-only (`403`). |
| **Training editing vs batch approval (D13)** | BDA and Sales | Managers and assigned BDAs may edit and publish training rules (`Training`). Sales cannot open Training (`403`). Only Managers approve rule suggestions in batches, view impact estimates, or run project-wide requalification. |
| **Brand locks after the first email attempt** | Everyone | Once the first email attempt reserves delivery, `PUT .../brand` refuses with `409 The brand is fixed after the first email, so replies stay in one thread.` |
| **Give to Sales requires a Qualified company, a note, and happens once** | Owning BDA and Manager (Sales `403`) | Prevents handing off unchecked companies (`409`), empty notes (`400`), or duplicate hand-offs (`409 <company> is already with Sales.`). |
| **Sales calls must be inside working hours and on your own (or unowned) leads** | Sales (and Manager for hours) | Refuses bookings outside the workspace working hours (`400`) and refuses acting on another Sales person's company (`403`). Only Managers can reassign Sales owners. |
| **Company DNA fetches only the company's own site; profile pages use the extension (D14)** | Everyone | The server never fetches LinkedIn or social profiles and never serves raw HTML. Extension captures accept company pages only (personal `/in/` profiles are refused unless D14 changes). |
| **No changes while in View as mode** | Manager in **View as** | **View as** is strictly read-only. Every write request (except switching/ending **View as** and signing out) answers `403 Read-only while viewing as someone else.`, and the server never swaps `req.user` or reads identity headers. |
| **The last active Manager cannot be demoted, revoked, or removed** | Managers | Prevents locking everyone out of workspace administration (`400 Keep at least one active administrator.`). |
| **Unassigned projects are invisible** | BDA and Sales | Any allowed route on a project you are not assigned to answers `404`, so project membership cannot be probed by ID. |
