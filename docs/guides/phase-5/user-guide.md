# IMT Phase 5 Team Guide

> **Menu change, December 2026:** the project pages are now grouped as **Daily work**, **Find companies**, **Outreach**, **Checks and answers** and **Reports and setup** for Managers and BDAs, and **Daily work** and **More** for Sales. Where this guide describes the older menu, use the [guide book](../imt-guide-book.md#left-navigation-rail).

## Build 33 guide for review and learning

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

The Manager opens AI agreement in Companies to compare the latest human decision for each check with the recommendation. Open scorecard measures activity and revenue separately. Under Training, compare Won with Lost and Replied with Not a fit.

A research note followed by a decision belongs to a single check. Verify counts against the actual reviews. At least five examples on each side are needed for the comparison shown. Rule suggestions require human approval and publication.

### Recorded exercise

**16 · 02:24 · Sales · Close a zero value deal**

Choose Other for Plan, type QC simulation, enter 0 for Monthly value and leave setup fee at zero. Retain USD. Select Save deal and open Won or lost.

Expected result — Fowler appears as Won with zero setup fee and zero monthly value. Practice counts can affect dashboards until cleanup.

**21 · 03:13 · Manager · Compare advice with decisions**

Expand AI agreement on Companies. Compare the final reviews with the two recommendations. Open scorecard to review offers and monthly revenue.

Expected result — The rehearsal showed 2 of 2. The earlier research note did not count as another final review. Revenue stays zero or displays a dash.

**22 · 03:23 · Manager · Check the learning threshold**

Review the scorecard, open Training and scroll to Won vs lost. Compare it with Replied vs not a fit. Do not approve new rules or start a new qualification job.

Expected result — The guide run had one win and no losses. IMT requested at least five on each side before making this comparison.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Reference images** were captured on earlier releases. Follow the current steps above for build 33.
Screenshots from build 11 appear in the [team guide](user-guide.md).
**Extended cases** require separate reviewer sign-off.
**Roles:** Manager, BDA, and Sales.

> **Safety note:** Never share passwords or API keys in chat or documents. Every example in this guide uses fictional sandbox data only (`sb-manager`, `sb-bda`, `sb-sales`, and `example.com` / `example.org` / `example.net` companies).

---

## What is new in Phase 5

Phase 5 adds learning from real outcomes to **Training** and brings deal revenue into the **Monday review scorecard**:

1. **Suggested rules from real outcomes (5.1):** On each project's **Training** page (`#projects/<id>/training`), a **Suggested rules** panel compares companies currently in **Won** against **Lost**, and companies that ever reached **Replied** against **Not a fit**. It proposes a rule only when enough companies back it, shows both counts (for example `Won 7 of 8 · Lost 1 of 12`), and lets you open **Show companies** to inspect the company names behind it. Suggestions are computed on the server with no AI calls and never change your rubric on their own.
2. **Batch approval, impact preview, one-version publish, and safe requalification (5.2):** A Manager can tick several suggested rules at once, click **Approve selected**, review the **Publish version** impact summary (how many results go out of date, how many companies are already past Qualified, how the score denominator changes, and the estimated token and dollar cost), publish one training version, and choose whether to start a project-wide requalification job. Requalifying is never automatic (neither on publish nor from scheduled DNA refresh) and never changes any company's stage. If a company in an **active stage from Qualified onward** (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, or `Later`) receives a different latest decision, IMT keeps its stage and shows **Result changed after retraining** (terminal stages `Won`, `Lost`, and `Not a fit` stay untouched without the flag).
3. **Training role boundary (D13):** Both **Managers** and **assigned BDAs** can edit draft rules, publish training versions, and run single-lead or explicit-selection (`scope: 'ids'`) checks. **Only Managers** can refresh, edit, dismiss, or batch-approve suggested rules, see the publish impact estimate, change the `A missing or weak website is an opportunity` project setting, or start project-wide requalification jobs (`stale`, `raw`, `stale_and_raw`, `all`). **Sales** has no access to **Training** or qualification jobs.
4. **Monthly and weekly revenue in the scorecard (5.3):** For **Manager** and **Sales**, the scorecard strip on **both Companies** (`#projects/<id>/leads`) **and Pipeline** (`#projects/<id>/pipeline`) gains a dark **Monthly revenue added** cell (showing added monthly revenue per currency, `Lost this month`, unvalued lost deals, and `Recurring now`), and the 6-week **Monday review scorecard** table gains **Revenue added** and **Revenue lost** columns. **Today** (`#projects/<id>/today`) also shows a `This week` summary line with **Open scorecard** jumping directly to **Companies** with the 6-week table open (`#projects/<id>/leads?scorecard=open`). Clicking any revenue figure opens a slide-over deals drawer listing the deals behind it. **BDAs** never see revenue figures or deal values on either **Companies** or **Pipeline**.

---

## Manager guide

### What you see in Phase 5

- **Sidebar (Project):** **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Sales leads**, and **Training** (plus **Overview**, **Review queue**, **Mailbox**, and **Research log** under **More**). Both **Companies** and **Pipeline** display the scorecard strip and **Monday review scorecard** with revenue.
- **Top bar (top right):** **View as** (`Manager | BDA | Sales`, opening a person picker when a role has more than one active account) for read-only inspection of what a BDA or Sales person sees.
- **Training → Suggested rules (`OUTCOME PATTERNS`):**
  - Header buttons: **Approve selected (`<n>`)** and **Refresh suggestions**.
  - Two comparison groups: **Won vs lost** and **Replied vs not a fit**.
  - Each rule card shows a selection checkbox, `Criterion` or `Exclusion` pill, rule sentence, evidence counts, **Show companies**, **Edit**, and **Dismiss**.
- **Training → Publish version modal:** Live impact summary (out-of-date counts, past-Qualified count, criteria count change, and token/cost estimate).
- **Training → Training versions:** Shows `Version <N> added <k> rules from suggestions` and lists the rules each version brought in.
- **Companies & Pipeline → Scorecard strip & Monday review scorecard:** Dark **Monthly revenue added** cell, weekly **Revenue added** and **Revenue lost** columns, **Edit targets** button (jumps to **Settings**), and the clickable deals drawer (company names link to each company's **Profile** tab).
- **Company page (4 tabs: Profile, Outreach, Qualification, Activity):**
  - Top banner **Result changed after retraining** on active stages (`Qualified` through `Proposal`, plus `Later`) with **Review result** opening **Qualification → Reasoning** (`#projects/<id>/leads/<leadId>/qualification/reasoning`).
  - **Profile → What changed** shows scheduled DNA refresh notes (when enabled in **Settings → Company refresh**); on a material website change, it only shows a **Requalify** suggestion button and never requalifies automatically.

![Manager can refresh suggested rules](img/manager-suggested-rules.png)

![Manager sees monthly revenue](img/manager-scorecard.png)

### Daily and weekly routine

1. **Monday review on Companies or Pipeline:** Open **Companies** or **Pipeline** (or click **Open scorecard** from **Today**, which opens **Companies** with the scorecard expanded). Check **Monthly revenue added**, **Lost this month**, and **Recurring now** in the dark scorecard cell, then click **Open scorecard** to inspect the last 6 weeks of **Revenue added** and **Revenue lost**. Click any figure to open the deals drawer and check the companies behind it.
2. **Weekly training review on Training:** Open **Training** in your project and scroll to **Suggested rules**. Click **Refresh suggestions** to recompute patterns from current project outcomes.
3. **Review and approve in one batch:** Open **Show companies** on each card to verify the evidence. For **Replied vs not a fit** cards, note the reminder `Learned from your own checks. Confirm before approving`. Edit wording or dismiss noisy suggestions, tick the ones you want, click **Approve selected**, and then click **Publish version `<N>`**.
4. **Decide whether to requalify:** Read the impact numbers and estimated token/cost line before confirming publish. After publishing, decide whether to click **Requalify now** or **Not now** (IMT never starts requalification automatically on publish or from scheduled DNA refresh).
5. **Resolve flagged companies:** If a requalification changes the latest check result of a company in an active stage from **Qualified** onward (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, or `Later`), review the **Result changed after retraining** banner with the BDA.

### Step-by-step jobs

#### 1. Refresh, inspect, edit, or dismiss suggested rules

1. Open **Training** from the left sidebar (`Project → Training`, `#projects/<id>/training`) and scroll to **Suggested rules**.
2. Check the counts at the top of each comparison group:
   - **Won vs lost** (`Won: <p> · Lost: <n>`): Compares companies currently in terminal stage **Won** vs **Lost**. Needs at least `5` Won and `5` Lost companies. With fewer, it shows `Not enough outcomes yet: <p> won and <n> lost. Each side needs 5.` and proposes nothing.
   - **Replied vs not a fit** (`Replied: <p> · Not a fit: <n>`): Compares companies that ever reached **Replied** (even if later **Won** or **Lost**) against companies currently in terminal stage **Not a fit**. Needs at least `5` on each side. With fewer, it shows `Not enough outcomes yet: <p> replied and <n> not a fit. Each side needs 5.`
3. Click **Refresh suggestions** (rate-limited to `10` refreshes per `15` minutes per account).
   - IMT checks stored company country, industry, employee band (`1-10`, `11-50`, `51-200`, `201-1000`, `1000+`), service fit, and (only when the Manager-only setting `A missing or weak website is an opportunity` is enabled in Project settings) site-health lines. No AI call is made and no contact details leave the server.
   - Archived companies with known outcomes are included. Rules already in your rubric or previously approved are skipped automatically.
4. On any suggestion card:
   - Read the badge (`Criterion` or `Exclusion`), the rule sentence, and the evidence line (for example `Won 7 of 8 · Lost 1 of 12`).
   - Click **Show companies** to expand the list of company names on both sides (up to `20` per side).
   - Click **Edit** to reword the sentence (single line, up to `800` characters) and click **Save** (toast `Suggested rule wording updated.`). Your wording stays if you refresh again.
   - Click **Dismiss** to remove a suggestion you do not want (toast `Suggested rule dismissed.`). It stays dismissed until total outcomes in that group grow by at least `50%`.

#### 2. Approve suggested rules in one batch and publish one version

1. In **Training → Suggested rules**, tick the checkbox beside every suggestion you want to adopt (up to `20` per batch; keep total criteria at `20` or fewer and total exclusions at `20` or fewer).
2. Click **Approve selected (`<n>`)**.
   - IMT adds every selected rule to the draft rubric in **one** project revision bump, marks those suggestions approved, and skips any normalized duplicates already in the rubric.
   - Toast confirms: `Approved <n> rules. Publish version <N> when ready.`
   - Approving **does not publish** and **does not change** any lead score, qualification run, or review.
3. Scroll to the top (or bottom of **Project training rules**) and click **Publish version `<N>`**.
4. In the **Publish version `<N>`** modal, review the impact summary:
   - How many current results will become out of date (`Publishing makes <X> results out of date.`) plus any already out of date (excluding raw, archived, and manually `Disqualified` leads).
   - How many of those companies are already past **Qualified** (`<Z> of these companies are already past Qualified and stay where they are.` — counting `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Won`, and `Later`).
   - How adding criteria changes the fit-score denominator (`Adding <c> criteria changes every score (it is criteria met out of <after>, not out of <before>).`).
   - Estimated token usage (`Requalifying all of them uses about <in> input and <out> output tokens`) and dollar cost (`(about $<cost>)`) when model prices are configured in **Settings → AI cost**.
5. Click **Publish version `<N>`** to confirm.
   - Toast confirms `Version <N> is live.`
   - Under **Training versions**, the new version records `Version <N> added <k> rules from suggestions` and lists each added rule. Click any version row to inspect its preserved snapshot and **Rules added from suggestions**.

#### 3. Requalify older results safely

1. Immediately after publishing (when at least one existing result is out of date), a banner appears at the top of **Training**: `Version <N> is live. Requalify <total> results now?`
2. Click **Requalify now** (or click **Not now** to defer; you can also start it later from the **Training** live box or the banner on **Companies**).
   - Requalification is always a deliberate click — neither publishing a training version nor **scheduled DNA refresh** (**Settings → Company refresh**, off by default) ever queues or runs automatic requalification. When a scheduled website refresh detects a material change, it only shows a **Requalify** button under **Profile → What changed** for the owning BDA or Manager.
3. In the **Requalify leads** dialog, confirm **Leads needing requalification (`<total>`)** matches the count from the publish summary, then click **Requalify `<total>` leads**.
   - The job runs on the server one lead at a time, so you can leave the page or click **Stop analysis** at any time.
   - Archived leads and manually **Disqualified** leads are skipped.
   - **Stage safety and terminal stages:** Requalifying **never** moves any company's stage. If a company in an **active stage from Qualified onward** (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, or `Later`) receives a different latest decision (such as `Not a target`), it keeps its stage and shows the badge **Result changed after retraining** on **Companies** and a notice banner at the top of its company page. Companies in **terminal stages** (`Won`, `Lost`, `Not a fit`) or before qualification (`New`, `Assigned`) keep their stage and do **not** show the retraining flag.
4. To resolve a flagged company, open it, click **Review result** on the banner — which opens the **Qualification** tab at the **Reasoning** section (`#projects/<id>/leads/<leadId>/qualification/reasoning`) — and submit **Record your review** (**Save review**). The flag clears while the company's stage stays intact.

#### 4. Review monthly and weekly revenue and open the deals drawer

1. Open **Companies** (`#projects/<id>/leads`) or **Pipeline** (`#projects/<id>/pipeline`), or click **Open scorecard** from the **This week** line on **Today** (`#projects/<id>/leads?scorecard=open`).
2. Read the dark **Monthly revenue added** cell at the right of the summary strip:
   - Headline figure: monthly value of **Won** deals closed in the current calendar month (primary currency first, extra currencies on separate lines such as `+ AED 4,000` — currencies are never combined).
   - `Lost this month: <amount>`: monthly value of **Lost** deals closed this month.
   - If any lost deal has no monthly value recorded, a line below reads `1 lost deal has no value` or `<n> lost deals have no value`.
   - `Recurring now: <amount>`: total monthly value of all companies currently in stage **Won**, regardless of when they closed (including archived companies).
3. Click **Open scorecard** to expand the 6-week **Monday review scorecard** table (weeks run Monday to Sunday in the workspace timezone, `Asia/Dubai` by default). You can also open **Pipeline** directly with the table expanded (`#projects/<id>/pipeline?scorecard=open`).
4. Review the **Revenue added** and **Revenue lost** columns for each week. (When you split the table **By lane**, **By brand**, or **By channel**, sub-rows show `–` in the revenue columns; totals remain on the weekly row.)
5. Click any clickable amount in the dark cell (**Monthly revenue added** or **Lost this month**) or any week's **Revenue added** / **Revenue lost** cell to open the deals drawer:
   - Check the date range and timezone, **Total**, and the table of deals (**Company**, **Plan** with lost reason underneath, **Monthly value** with `Setup <currency> <amount>` underneath if a setup fee was recorded or `No value recorded` if blank, and **Date**).
   - Click any company name to jump to its company page (**Profile** tab, `#projects/<id>/leads/<leadId>/profile`). Archived companies show an **Archived** tag and remain counted because their revenue is real.
   - Press `Escape` or click `X` to close the drawer.

---

## BDA guide

### What you see in Phase 5

- **Sidebar (Project):** **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, and **Training** (plus **Overview**, **Review queue**, and **Research log** under **More**; no **Sales leads** or **Mailbox**).
- **Training (`Project → Training`, `#projects/<id>/training`):**
  - Under **D13**, you can add/remove sources, run **Train AI**, edit draft rules in **Project training rules**, click **Save draft**, and click **Publish version `<N>`** on projects you are assigned to.
  - When you click **Publish version `<N>`**, you see a direct confirmation (`Publish these rules for future checks? Existing results will need requalification.`) without the Manager's impact/cost breakdown, and you do not see the post-publish project-wide requalify banner.
  - Under **Suggested rules**, you can read the **Won vs lost** and **Replied vs not a fit** counts, read every suggested rule card, and click **Show companies** to see which companies backed each pattern. You do **not** see selection checkboxes, **Approve selected**, **Refresh suggestions**, **Edit**, or **Dismiss**.
  - Under **Training versions**, you can see which rules each published version added from suggestions.
  - When older results need requalification after a publish, you see `Ask an administrator to requalify them.` rather than the project-wide requalify button. (You can still run single-lead checks and confirmed runs on companies you select on assigned projects, subject to the workspace BDA batch size — default `10` — and rolling hourly cap — default `30` — configured under **Settings → Sales process → Qualification**.)
- **Companies & Pipeline (`Project → Companies`, `Project → Pipeline`):**
  - Both show the 4-cell scorecard strip and 6-week **Monday review scorecard** table (`Contacts this week`, `Positive replies`, `Calls held`, `Proposals out`, and weekly metrics), with **no dark revenue cell**, **no Revenue added / Revenue lost columns**, and **no deals drawer**.
  - If a Manager requalifies companies after retraining and a company in an active stage (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, or `Later`) flips its latest check result, you see the **Result changed after retraining** badge in **Companies** and the notice banner on its company page.
- **Company page (Profile, Outreach, Qualification, Activity):**
  - Clicking **Review result** on the retraining banner jumps to the **Qualification** tab at the **Reasoning** section (`#projects/<id>/leads/<leadId>/qualification/reasoning`).
  - Under **Profile → What changed**, if scheduled DNA refresh detects a material website change on a company assigned to you, IMT keeps the existing score and stage and only shows a **Requalify** button for you to click explicitly (never automatic).

![BDA sees outcome counts without the refresh button](img/bda-suggested-rules.png)

![BDA sees four activity measures](img/bda-scorecard.png)

### Daily routine

1. Check **Companies** for any of your companies showing the **Result changed after retraining** badge after a Manager publishes updated rules and requalifies older leads.
2. Open any flagged company, click **Review result** (opens **Qualification → Reasoning**), inspect the new criteria/exclusion evidence against the updated rubric, and submit **Record your review** (or discuss with your Manager). The company stays in its current stage while you review.
3. Open **Training** when refining qualification rules on an assigned project: check **Suggested rules** and **Show companies** to see which industries, countries, sizes, or services have been winning or replying, and coordinate with your Manager if you want suggestions approved in a batch or older leads requalified across the project.

### Step-by-step jobs

#### 1. Read suggested rules and evidence companies

1. Open **Training** (`Project → Training`) and scroll to **Suggested rules**.
2. Read the **Won vs lost** and **Replied vs not a fit** cards.
3. Click **Show companies** on any card to see the positive and negative company lists behind the counts.
4. If you spot a rule worth adding from the suggestions, ask your Manager to approve it in a batch (or refine manual draft rules in **Project training rules**).

#### 2. Edit and publish training rules on an assigned project (D13)

1. Open **Training** on a project you are assigned to.
2. Edit **Business context & ideal customer**, **Positive qualification criteria**, **Exclusion rules**, **Service categories**, or **Open questions**, then click **Save draft**.
3. Resolve and remove any **Open questions** (or click **Mark resolved & clear**).
4. Click **Publish version `<N>`**, confirm `Publish these rules for future checks? Existing results will need requalification.`, and click **Publish version `<N>`**.
5. If older leads should be requalified across the project on the new version, ask a Manager to run the project-wide requalification job (`scope: 'stale'`).

#### 3. Resolve a company flagged "Result changed after retraining"

1. On **Companies**, look for the **Result changed after retraining** badge under **Fit score · qualification**, or open a company with the top notice `Result changed after retraining. The latest check returned <decision>, while this company stays at <stage>. Review the new result to resolve.` (Note: terminal stages `Won`, `Lost`, and `Not a fit` never display this flag.)
2. Click **Review result** to open the **Qualification** tab with the **Reasoning** section expanded (`#projects/<id>/leads/<leadId>/qualification/reasoning`) and compare the new criteria/exclusion evidence with the conversation already underway.
3. Complete **Record your review** (choose **Final decision**, enter at least `15` characters under **Your reasoning**, and click **Save review**). The flag clears while the company keeps its stage.

---

## Sales guide

### What you see in Phase 5

- **Sidebar (Project):** **Sales leads**, **Calls**, **Companies**, and **Pipeline** (plus **Overview** and **Campaigns** under **More**). **Training** does not appear in your sidebar; Sales cannot view or edit training rules, suggested rules, impact previews, or qualification jobs.
- **Companies & Pipeline (`#projects/<id>/leads`, `#projects/<id>/pipeline`):**
  - Both display the dark **Monthly revenue added** cell in the scorecard strip (`Monthly revenue added`, `Lost this month`, unvalued lost-deal count if any, and `Recurring now`) and the **Revenue added** and **Revenue lost** columns inside **Monday review scorecard** for every project you are assigned to.
  - Clicking any revenue figure opens the slide-over deals drawer listing the exact Won or Lost deals behind that number; clicking a company name opens its **Profile** tab (`#projects/<id>/leads/<leadId>/profile`).
- **Company pages (Profile, Outreach, Qualification, Activity):** If a company in an active stage (`Qualified` through `Proposal`, plus `Later`) was requalified by a Manager and its latest check decision changed, its stage **never** moves backward. You may see the read-only informational banner **Result changed after retraining** (with no **Review result** button; Sales does not submit qualification reviews). Terminal stages (`Won`, `Lost`, `Not a fit`) never show this flag.

![Sales can see monthly revenue](img/sales-scorecard.png)

### Daily and weekly routine

1. Keep recording accurate **Deal** details whenever you mark a company **Won** (plan, monthly value, currency, and optional setup fee) or **Lost** (lost reason, and optional monthly value if an offer amount was on the table) on **Sales leads** (`#projects/<id>/sales`). Remember **Won** and **Lost** are always recorded through **Sales leads**, never through the general stage dropdown.
2. Remember that revenue is grouped by the date the company moved into **Won** or **Lost** — editing a deal amount later updates the figure in the week it originally closed without shifting it to a new week.
3. Before the Monday review, open **Companies** or **Pipeline** (or click **Open scorecard** from **Today**) and inspect **Monthly revenue added**, **Lost this month**, **Recurring now**, and the 6-week table. Click any figure to verify every deal listed in the drawer.

### Step-by-step jobs

#### 1. Check revenue figures and inspect the deals behind them

1. Open **Companies** (`#projects/<id>/leads`) or **Pipeline** (`#projects/<id>/pipeline`) on an assigned project (or click **Open scorecard** on **Today**).
2. Check the dark **Monthly revenue added** cell on the scorecard strip:
   - Click the top monthly amount to open the **Monthly revenue added** drawer for the current calendar month.
   - Click `Lost this month: ...` (when present) to open the **Lost this month** drawer.
   - Check `Recurring now: ...` to see total active monthly recurring revenue across all companies currently at stage **Won**.
3. Click **Open scorecard** to inspect the last 6 weeks (**Revenue added** and **Revenue lost**).
4. Click any weekly figure to open the deals drawer for that Monday–Sunday week.
   - Confirm each company, plan, monthly value (or `No value recorded` on unvalued lost deals), optional setup fee (`Setup <currency> <amount>`), and closing date.
   - Click a company name to open its **Profile** tab (`#projects/<id>/leads/<leadId>/profile`) if a deal value or lost reason needs correction.

---

## What you cannot do, and why

The server enforces every rule below even if someone calls an API route directly:

| Rule | Who it applies to | Why the server enforces it |
|---|---|---|
| **Suggested rules never edit the rubric or any lead result on their own** | Everyone | Suggestions are proposals computed from stored outcomes and company attributes (`country`, `industry`, employee band, `service_fit`, and optional `site_health`), with zero AI calls and no contact details. Only explicit batch approval changes the draft rubric. |
| **No suggestions when either side has fewer than 5 companies** | Everyone | Prevents misleading rules from a handful of deals. Both groups (`Won vs lost` and `Replied vs not a fit`) require at least `5` companies on each side before proposing anything. |
| **Only Managers refresh, edit, dismiss, or batch-approve suggested rules** | BDA (`403`) and Sales (`403`) | Protects the shared rubric from unreviewed bulk changes. BDAs can read suggested rules and their evidence companies on assigned projects; Sales is refused (`403 Sales cannot do this.`) on every Training route before project lookup. |
| **Only Managers view the publish impact estimate, change `weak_site_opportunity`, or start project-wide requalification jobs** | BDA (`403`) and Sales (`403`) | Project-wide requalification spends AI credits across every out-of-date lead, so estimating cost (`GET .../training/impact`) and starting project-wide scopes (`stale`, `raw`, `stale_and_raw`, `all`) stay Manager-only. Under **D13**, assigned BDAs may still edit draft rules, publish training versions, and run single-lead or explicit `scope: 'ids'` checks. |
| **No automatic requalification on publish or from scheduled DNA refresh** | Everyone | Requalifying spends AI credits and requires human judgment. Publishing a new training version waits for a Manager to start a job explicitly, and scheduled DNA refresh (**Settings → Company refresh**, off by default) only writes change notes and suggests **Requalify** to the owning BDA or Manager on a material change — it never queues or runs automatic requalification. |
| **No rubric with more than 20 criteria or 20 exclusions** | Manager | Batch approval checks the combined total in a transaction and refuses the whole batch with `409` if approving would exceed `20` criteria or `20` exclusions. |
| **No partial batch approval on stale revisions or invalid IDs** | Manager | If the project changed in another session (`409`) or any ID in the batch is missing, non-pending, or from another project (`404`), nothing in the batch is approved. |
| **Requalifying never moves a company's stage; terminal stages do not carry the retraining flag** | Everyone | Active companies from **Qualified** onward (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Later`) keep their stage and show **Result changed after retraining** until reviewed. Companies in terminal stages (`Won`, `Lost`, `Not a fit`) or before qualification (`New`, `Assigned`) keep their stage with no retraining flag. |
| **Terminal deal stages (`Won`, `Lost`) are recorded only on Sales leads** | Everyone | Setting `Won` or `Lost` through the general status route is refused (`409 Record the deal in Sales leads.`) so every closed deal carries its outcome, currency, and plan or lost reason for accurate scorecard revenue. |
| **BDAs cannot see or request revenue figures or deals** | BDA (`403`) | Deal values are compensation-sensitive and outside the BDA role. Both **Companies** and **Pipeline** hide all revenue UI for BDAs, `GET .../scorecard` omits every revenue field for BDA, and `GET .../revenue/deals` returns `403 Sales or Manager access required.` before project lookup. |
| **Currencies are never converted or summed together** | Everyone | IMT has no exchange-rate conversion, so `USD`, `AED`, `EUR`, and `GBP` always stay on separate lines. |
| **Revenue follows the latest move into Won or Lost, and only counts companies still in that stage** | Everyone | Editing a deal later updates its value in its closing period without shifting weeks. Moving a company out of **Won** (for example back to **Proposal** or to **Lost**) removes it from **Recurring now** and **Revenue added**. |
| **No access to unassigned projects** | BDA and Sales (`404`) | Every allowlisted project-scoped route returns `404` for a project the account is not assigned to so project membership cannot be probed by ID. (Disallowed Sales routes answer `403` before reading the project.) |
| **No changes while in View as mode** | Manager in **View as** (`403`) | **View as** is strictly read-only. Every write request (refreshing, editing, dismissing, approving, publishing, starting jobs, reviewing) returns `403` until the Manager clicks **Back to my view**. |
