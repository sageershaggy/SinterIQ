# IMT Phase 5 Team Guide

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Build covered:** **Pending** — drafted before Phase 5 deployment to the sandbox (covers tasks **5.1**, **5.2**, and **5.3**).
**Sandbox screenshots:** **Pending** — to be captured from the sandbox (`sb-manager`, `sb-bda`, `sb-sales`) after deployment and stored in `docs/guides/phase-5/img/`.
**Walkthrough status:** **Pending** — live reviewer walkthrough on the sandbox runs after deployment.
**Roles:** Manager, BDA, and Sales.

> **Safety note:** Never share passwords or API keys in chat or documents. Every example in this guide uses fictional sandbox data only (`sb-manager`, `sb-bda`, `sb-sales`, and `example.com` / `example.org` / `example.net` companies).

---

## What is new in Phase 5

Phase 5 adds learning from real outcomes to **Training** and brings deal revenue into the **Monday review scorecard**:

1. **Suggested rules from real outcomes (5.1):** On each project's **Training** page, a new **Suggested rules** panel compares companies that **Won** against **Lost**, and companies that **Replied** against **Not a fit**. It proposes a rule only when enough companies back it, shows both counts (for example `Won 7 of 8 · Lost 1 of 12`), and lets you open **Show companies** to inspect the company names behind it. Suggestions are computed on the server with no AI calls and never change your rubric on their own.
2. **Batch approval, impact preview, one-version publish, and safe requalification (5.2):** A Manager can tick several suggested rules at once, click **Approve selected**, review the **Publish version** impact summary (how many results go out of date, how many companies are already past Qualified, how the score denominator changes, and the estimated token and dollar cost), publish one training version, and choose whether to start a project-wide requalification job. Requalifying never moves any company backward in its stage; if a company at **Qualified** or later receives a different latest decision, IMT keeps its stage and shows **Result changed after retraining**.
3. **Training role boundary (D13):** Both **Managers** and **assigned BDAs** can edit draft rules and publish training versions. **Only Managers** can refresh, edit, dismiss, or batch-approve suggested rules, see the publish impact estimate, or start project-wide requalification jobs. **Sales** has no access to **Training**.
4. **Monthly and weekly revenue in the scorecard (5.3):** For **Manager** and **Sales**, the scorecard strip on **Companies** gains a dark **Monthly revenue added** cell (showing added monthly revenue per currency, `Lost this month`, unvalued lost deals, and `Recurring now`), and the 6-week **Monday review scorecard** table gains **Revenue added** and **Revenue lost** columns. Clicking any figure opens a slide-over drawer listing the deals behind it. **BDAs** never see revenue figures or deal values.

---

## Manager guide

### What you see in Phase 5

- **Sidebar (Project):** **Companies** (contains the scorecard strip and **Monday review scorecard** with revenue), **Training** (contains **Project training rules**, **Training versions**, and **Suggested rules**), plus **Sales leads**, **Calls**, **Pipeline**, **Campaigns**, **Signals**, **Sequences**, and **Inbox**.
- **Top bar (top right):** **View as** (`Manager | BDA | Sales`) for read-only inspection of what a BDA or Sales person sees.
- **Training → Suggested rules (`OUTCOME PATTERNS`):**
  - Header buttons: **Approve selected (`<n>`)** and **Refresh suggestions**.
  - Two comparison groups: **Won vs lost** and **Replied vs not a fit**.
  - Each rule card shows a selection checkbox, `Criterion` or `Exclusion` pill, rule sentence, evidence counts, **Show companies**, **Edit**, and **Dismiss**.
- **Training → Publish version modal:** Live impact summary (out-of-date counts, past-Qualified count, criteria count change, and token/cost estimate).
- **Training → Training versions:** Shows `Version <N> added <k> rules from suggestions` and lists the rules each version brought in.
- **Companies → Scorecard strip & Monday review scorecard:** Dark **Monthly revenue added** cell, weekly **Revenue added** and **Revenue lost** columns, and the clickable deals drawer.

> **Pending sandbox screenshots (Manager):**
> - `img/manager-suggested-rules.png` — **Training → Suggested rules** panel with **Won vs lost** and **Replied vs not a fit** cards, checkboxes, and **Approve selected**.
> - `img/manager-publish-impact.png` — **Publish version** dialog showing out-of-date counts, past-Qualified count, criteria change, and token/cost estimate.
> - `img/manager-scorecard-revenue.png` — **Companies** scorecard strip with **Monthly revenue added** and the 6-week **Monday review scorecard** table (**Revenue added** / **Revenue lost**).
> - `img/manager-revenue-drawer.png` — Slide-over deals drawer listing companies, plans, monthly values, setup fees, and dates.

### Daily and weekly routine

1. **Monday review on Companies:** Open **Companies** (or click **Open scorecard** from **Today**). Check **Monthly revenue added**, **Lost this month**, and **Recurring now** in the dark scorecard cell, then click **Open scorecard** to inspect the last 6 weeks of **Revenue added** and **Revenue lost**. Click any figure to open the deals drawer and check the companies behind it.
2. **Weekly training review on Training:** Open **Training** in your project and scroll to **Suggested rules**. Click **Refresh suggestions** to recompute patterns from current project outcomes.
3. **Review and approve in one batch:** Open **Show companies** on each card to verify the evidence. For **Replied vs not a fit** cards, remember the reminder `Learned from your own checks. Confirm before approving`. Edit wording or dismiss noisy suggestions, tick the ones you want, click **Approve selected**, and then click **Publish version `<N>`**.
4. **Decide whether to requalify:** Read the impact numbers and estimated token/cost line before confirming publish. After publishing, decide whether to click **Requalify now** or **Not now**.
5. **Resolve flagged companies:** If a requalification changes the latest check result of a company already at **Qualified** or later, review the **Result changed after retraining** banner with the BDA.

### Step-by-step jobs

#### 1. Refresh, inspect, edit, or dismiss suggested rules

1. Open **Training** from the left sidebar (`Project → Training`) and scroll to **Suggested rules**.
2. Check the counts at the top of each comparison group:
   - **Won vs lost** (`Won: <p> · Lost: <n>`): Needs at least `5` Won and `5` Lost companies. With fewer, it shows `Not enough outcomes yet: <p> won and <n> lost. Each side needs 5.` and proposes nothing.
   - **Replied vs not a fit** (`Replied: <p> · Not a fit: <n>`): Needs at least `5` Replied and `5` Not a fit companies. A company that ever reached **Replied** counts as positive even if it later moved to **Lost** or **Won**. With fewer, it shows `Not enough outcomes yet: <p> replied and <n> not a fit. Each side needs 5.`
3. Click **Refresh suggestions** (rate-limited to `10` refreshes per `15` minutes).
   - IMT checks stored company country, industry, employee band (`1-10`, `11-50`, `51-200`, `201-1000`, `1000+`), service fit, and (only when weak-site opportunity is enabled) site-health lines. No AI call is made and no contact details leave the server.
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
   - How many current results will become out of date (`Publishing makes <X> results out of date.`) plus any already out of date.
   - How many of those companies are already past **Qualified** (`<Z> of these companies are already past Qualified and stay where they are.`).
   - How adding criteria changes the fit-score denominator (`Adding <c> criteria changes every score (it is criteria met out of <after>, not out of <before>).`).
   - Estimated token usage (`Requalifying all of them uses about <in> input and <out> output tokens`) and dollar cost (`(about $<cost>)`) when model prices are configured in **Settings → AI cost**.
5. Click **Publish version `<N>`** to confirm.
   - Toast confirms `Version <N> is live.`
   - Under **Training versions**, the new version records `Version <N> added <k> rules from suggestions` and lists each added rule. Click any version row to inspect its preserved snapshot and **Rules added from suggestions**.

#### 3. Requalify older results safely

1. Immediately after publishing (when at least one existing result is out of date), a banner appears at the top of **Training**: `Version <N> is live. Requalify <total> results now?`
2. Click **Requalify now** (or click **Not now** to defer; you can also start it later from the **Training** live box or the banner on **Companies**).
3. In the **Requalify leads** dialog, confirm **Leads needing requalification (`<total>`)** matches the count from the publish summary, then click **Requalify `<total>` leads**.
   - The job runs on the server one lead at a time, so you can leave the page or click **Stop analysis** at any time.
   - Archived leads and manually **Disqualified** leads are skipped.
   - **Stage safety:** Requalifying **never** moves a company backward in its stage. If a company at **Qualified**, **Contacted**, or later receives a different latest decision (such as `Not a target`), it keeps its stage and shows the badge **Result changed after retraining** on **Companies** and a notice banner on its company page.
4. To resolve a flagged company, open it, click **Review result** on the banner (which opens the **Reasoning** tab), and record a human review decision. The flag clears while the company's stage stays intact.

#### 4. Review monthly and weekly revenue and open the deals drawer

1. Open **Companies** (`Project → Companies`), or click **Open scorecard** from the **This week** line on **Today**.
2. Read the dark **Monthly revenue added** cell at the right of the summary strip:
   - Headline figure: monthly value of **Won** deals closed in the current calendar month (primary currency first, extra currencies on separate lines such as `+ AED 4,000` — currencies are never combined).
   - `Lost this month: <amount>`: monthly value of **Lost** deals closed this month.
   - If any lost deal has no monthly value recorded, a line below reads `1 lost deal has no value` or `<n> lost deals have no value`.
   - `Recurring now: <amount>`: total monthly value of all companies currently in stage **Won**, regardless of when they closed (including archived companies).
3. Click **Open scorecard** to expand the 6-week **Monday review scorecard** table (weeks run Monday to Sunday in the workspace timezone, `Asia/Dubai` by default).
4. Review the **Revenue added** and **Revenue lost** columns for each week. (When you split the table **By lane**, **By brand**, or **By channel**, sub-rows show `–` in the revenue columns; totals remain on the weekly row.)
5. Click any clickable amount in the dark cell (**Monthly revenue added** or **Lost this month**) or any week's **Revenue added** / **Revenue lost** cell to open the deals drawer:
   - Check the date range and timezone, **Total**, and the table of deals (**Company**, **Plan** with lost reason underneath, **Monthly value** with `Setup <currency> <amount>` underneath if a setup fee was recorded or `No value recorded` if blank, and **Date**).
   - Click any company name to jump to its company page. Archived companies show an **Archived** tag and remain counted because their revenue is real.
   - Press `Escape` or click `X` to close the drawer.

---

## BDA guide

### What you see in Phase 5

- **Training (`Project → Training`):**
  - You can still add sources, run **Train AI**, edit draft rules in **Project training rules**, click **Save draft**, and click **Publish version `<N>`** on projects you are assigned to (**D13**).
  - When you click **Publish version `<N>`**, you see a direct confirmation (`Publish these rules for future checks? Existing results will need requalification.`) without the Manager's impact/cost breakdown.
  - Under **Suggested rules**, you can read the **Won vs lost** and **Replied vs not a fit** counts, read every suggested rule card, and click **Show companies** to see which companies backed each pattern. You do **not** see selection checkboxes, **Approve selected**, **Refresh suggestions**, **Edit**, or **Dismiss**.
  - Under **Training versions**, you can see which rules each published version added from suggestions.
  - When older results need requalification after a publish, you see `Ask an administrator to requalify them.` rather than the project-wide requalify button.
- **Companies (`Project → Companies`):**
  - The **Monday review scorecard** strip and 6-week table show your pipeline counts and rates (`Contacts this week`, `Positive replies`, `Calls held`, `Proposals out`, and weekly metrics), with **no revenue cell**, **no Revenue added / Revenue lost columns**, and **no deals drawer**.
  - If a Manager requalifies companies after retraining and a company at **Qualified** or later flips its latest check result, you see the **Result changed after retraining** badge in the list and the notice banner on the company page.

> **Pending sandbox screenshots (BDA):**
> - `img/bda-training-suggestions.png` — **Training** as `sb-bda` showing **Save draft** and **Publish version** enabled (D13) and **Suggested rules** cards in read-only mode (with **Show companies**, no approve/edit/dismiss/refresh buttons).
> - `img/bda-scorecard-no-revenue.png` — **Companies** scorecard as `sb-bda` showing the 4-cell strip and 6-week table with no revenue columns.

### Daily routine

1. Check **Companies** for any of your companies showing the **Result changed after retraining** badge after a Manager publishes updated rules and requalifies older leads.
2. Open any flagged company, click **Review result**, inspect the new **Reasoning** against the updated rubric, and record a human review (or discuss with your Manager). The company stays in its current stage while you review.
3. Open **Training** when refining qualification rules on an assigned project: check **Suggested rules** and **Show companies** to see which industries, countries, sizes, or services have been winning or replying, and coordinate with your Manager if you want suggestions approved in a batch or older leads requalified.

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
5. If older leads should be requalified across the project on the new version, ask a Manager to run the project-wide requalification job.

#### 3. Resolve a company flagged "Result changed after retraining"

1. On **Companies**, look for the **Result changed after retraining** badge under **Fit score · qualification**, or open a company with the top notice `Result changed after retraining. The latest check returned <decision>, while this company stays at <stage>. Review the new result to resolve.`
2. Click **Review result** to jump to the **Reasoning** tab and compare the new criteria/exclusion evidence with the conversation already underway.
3. Record your human review decision and notes. The flag clears while the company keeps its stage.

---

## Sales guide

### What you see in Phase 5

- **Companies (`Project → Companies`):**
  - You see the dark **Monthly revenue added** cell in the scorecard strip (`Monthly revenue added`, `Lost this month`, unvalued lost-deal count if any, and `Recurring now`) and the **Revenue added** and **Revenue lost** columns inside **Monday review scorecard** for every project you are assigned to.
  - Clicking any revenue figure opens the slide-over deals drawer listing the exact Won or Lost deals behind that number.
  - **Training** does not appear in your sidebar. Sales cannot view or edit training rules, suggested rules, impact previews, or qualification jobs.
- **Company pages:** If a company already in your pipeline was requalified by a Manager and its latest check decision changed, its stage **never** moves backward. You may see the informational banner **Result changed after retraining** (read-only; Sales does not submit qualification reviews).

> **Pending sandbox screenshots (Sales):**
> - `img/sales-scorecard-revenue.png` — **Companies** as `sb-sales` showing **Monthly revenue added** and the 6-week **Monday review scorecard** with **Revenue added** and **Revenue lost** columns.

### Daily and weekly routine

1. Keep recording accurate **Deal** details whenever you mark a company **Won** (plan, monthly value, currency, and optional setup fee) or **Lost** (lost reason, and optional monthly value if an offer amount was on the table) on **Sales leads**.
2. Remember that revenue is grouped by the date the company moved into **Won** or **Lost** — editing a deal amount later updates the figure in the week it originally closed without shifting it to a new week.
3. Before the Monday review, open **Companies** (or click **Open scorecard** from **Today**) and inspect **Monthly revenue added**, **Lost this month**, **Recurring now**, and the 6-week table. Click any figure to verify every deal listed in the drawer.

### Step-by-step jobs

#### 1. Check revenue figures and inspect the deals behind them

1. Open **Companies** (`Project → Companies`) on an assigned project.
2. Check the dark **Monthly revenue added** cell on the scorecard strip:
   - Click the top monthly amount to open the **Monthly revenue added** drawer for the current calendar month.
   - Click `Lost this month: ...` (when present) to open the **Lost this month** drawer.
   - Check `Recurring now: ...` to see total active monthly recurring revenue across all companies currently at stage **Won**.
3. Click **Open scorecard** to inspect the last 6 weeks (**Revenue added** and **Revenue lost**).
4. Click any weekly figure to open the deals drawer for that Monday–Sunday week.
   - Confirm each company, plan, monthly value (or `No value recorded` on unvalued lost deals), optional setup fee (`Setup <currency> <amount>`), and closing date.
   - Click a company name to open its record if a deal value or lost reason needs correction.

---

## What you cannot do, and why

The server enforces every rule below even if someone calls an API route directly:

| Rule | Who it applies to | Why the server enforces it |
|---|---|---|
| **Suggested rules never edit the rubric or any lead result on their own** | Everyone | Suggestions are proposals computed from stored outcomes and company attributes (`country`, `industry`, employee band, `service_fit`, and optional `site_health`), with zero AI calls and no contact details. Only explicit batch approval changes the draft rubric. |
| **No suggestions when either side has fewer than 5 companies** | Everyone | Prevents misleading rules from a handful of deals. Both groups (`Won vs lost` and `Replied vs not a fit`) require at least `5` companies on each side before proposing anything. |
| **Only Managers refresh, edit, dismiss, or batch-approve suggested rules** | BDA (`403`) and Sales (`403`) | Protects the shared rubric from unreviewed bulk changes. BDAs can read suggested rules and their evidence companies on assigned projects; Sales has no Training access at all. |
| **Only Managers view the publish impact estimate or start project-wide requalification jobs** | BDA (`403`) and Sales (`403`) | Project-wide requalification spends AI credits across every out-of-date lead, so estimating cost (`GET .../training/impact`) and starting project-wide scopes (`stale`, `raw`, `stale_and_raw`, `all`) stay Manager-only. Under **D13**, assigned BDAs may still edit draft rules and publish training versions. |
| **No rubric with more than 20 criteria or 20 exclusions** | Manager | Batch approval checks the combined total in a transaction and refuses the whole batch with `409` if approving would exceed `20` criteria or `20` exclusions. |
| **No partial batch approval on stale revisions or invalid IDs** | Manager | If the project changed in another session (`409`) or any ID in the batch is missing, non-pending, or from another project (`404`), nothing in the batch is approved. |
| **Requalifying never moves a company backward in its stage** | Everyone | A company already at **Qualified**, **Contacted**, **Replied**, or later keeps its pipeline stage even if updated rules rate it `Not a target`. IMT flags it with **Result changed after retraining** for human review instead of disrupting active outreach or sales. |
| **BDAs cannot see or request revenue figures or deals** | BDA (`403`) | Deal values are compensation-sensitive and outside the BDA role. `GET .../scorecard` omits all revenue fields for BDA, and `GET .../revenue/deals` returns `403 Sales or Manager access required.` |
| **Currencies are never converted or summed together** | Everyone | IMT has no exchange-rate conversion, so `USD`, `AED`, `EUR`, and `GBP` always stay on separate lines. |
| **Revenue follows the latest move into Won or Lost, and only counts companies still in that stage** | Everyone | Editing a deal later updates its value in its closing period without shifting weeks. Moving a company out of **Won** (for example back to **Proposal** or to **Lost**) removes it from **Recurring now** and **Revenue added**. |
| **No access to unassigned projects** | BDA and Sales (`404`) | Every project-scoped route returns `404` for a project the account is not assigned to so project membership cannot be probed by ID. |
| **No changes while in View as mode** | Manager in **View as** (`403`) | **View as** is strictly read-only. Every write request (refreshing, editing, dismissing, approving, publishing, starting jobs) returns `403` until the Manager clicks **Back to my view**. |
