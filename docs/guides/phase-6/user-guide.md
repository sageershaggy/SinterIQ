# Phase 6 team guide

## Build 33 guide for workspace administration and cost

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

The Manager can model workload under Settings → AI cost planner. Your data describes export limits. Request history supports investigation of operation traces. Hosting controls are specific to the installation.

Use Reset defaults after comparison. Read the export notice without requesting a ZIP. Separate tenant administration, trace privacy, retention and restore cases require an isolated installation. Never place a workspace export in the team handoff.

### Recorded exercise

**23 · 03:32 · Manager · Estimate the workload**

Expand AI cost planner in Settings. Enter 10 for Leads / day. Keep 22 workdays and five candidates per lead. Compare the six estimates and the displayed workload.

Expected result — Expect 220 leads and 1,100 candidates per month. The estimates depend on pricing. Changing the preview makes no paid calls.

**24 · 03:41 · Manager · Protect workspace data**

Reset defaults in the planner and collapse it. Open Your data. Read the availability and request limits, then close the panel. Leave previous exports untouched.

Expected result — The Manager can see the export controls. A download is available for 24 hours. This exercise creates no export.

**26 · 04:02 · Manager · Leave a clean workspace**

Open Projects. On your own QC Dealer Applications card choose More actions and Delete project. Verify the name and counts. Type the exact name. Confirm Delete project. Refresh the library.

Expected result — The rehearsal ended with zero projects, zero deliveries and all four accounts preserved. Never remove a colleague’s project to match that count.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

## What is new in Phase 6

Use the setup checklist, edit workspace details, estimate AI spend and review requests. The example uses a fictional distributor called Alder Depot. Screenshots show sandbox build 29. Workspace-specific details are masked. Your data and the cost planner were inspected on build 33. Availability of platform tools depends on the installation.

## Manager

1. For a new customer install only, follow the private setup link. Enter your name and username. Enter and confirm a password with at least 15 characters. Choose **Create Manager account**. Do not forward the link.
2. In an existing workspace, open **Settings → Open setup guide**. Click **Company and offers**. Enter the public company name, address and time zone. Save the workspace. Check logo, brand, email footer, stage labels and audit target. Use a distinct label for each stage.
3. Open **First project**. Enter a project name, your public website and a description of the buyers you want. For this exercise target wholesale dealers who process account forms by email. Choose **Create project**. Capture the website and draft rules. Choose **Review and publish**. Check each condition before publishing. Put each service on one line. Keep its description on that same line.
4. Use **Mailbox** to add a matching brand mailbox once approved. For the sandbox exercise skip mailbox setup. Never test a real inbox or send mail during this exercise.
5. Under **First list**, select **Import**. Choose the [practice CSV](test-companies.csv). Review duplicates, warnings and assignment before confirming. Click **Qualify imported leads** separately when verification is wanted and approved. The file uses reserved example domains, so it cannot validate live websites.
6. Under **Team**, check project assignments for a BDA and Sales. Use existing sandbox accounts. Choose **Refresh progress**, then **Finish setup** when both required items are done. **Leave setup** closes the checklist. Reopen it from Settings.
7. Start each day in **Today**. Check unassigned companies and waiting replies. Review cases with missing evidence before moving them forward.

![Five steps in the sandbox setup checklist](img/setup.png)

### Estimate cost

1. In **Settings**, expand **AI cost planner**. Choose **Reset defaults**. Confirm 25 leads a day, 22 days, five candidates per lead, 550 leads and 2,750 candidates a month.
2. Uncheck **Company DNA**. Check the six estimates. Use the edit button beside a feature to change its frequency and token counts. Enter missing external prices before relying on the total.
3. Select **Clear all** to see zero. Restore with **Select all**. Use **Download CSV** or **Print**. Closing the preview leaves provider settings and recorded charges unchanged.

![Monthly estimates in the sandbox](img/planner-1440.png)

![The same estimate at phone width](img/planner-390.png)

### Investigate a decision

1. Open **Settings → Request history**. Choose the project. Enter the company ID and select **Load requests**. Filter by outcome, model or time. In build 29 also check the unfiltered error list if the company filter misses a failure.
2. Select **Inspect operations**. Compare the search, retrieved domains, AI attempts, response status and recorded tokens. Compare the saved decision with the model output. Count each provider call once. HTTP attempts and AI summaries overlap.
3. When available, follow **Parent trace ID** for queued work. **Enable AI capture** is only for approved test data. Capture starts off. It stores selected sanitized details, never hidden reasoning. Some fields are withheld. Missing usage is unknown. Do not treat it as free.
4. Access to details is audited. Captures expire in 24 hours with limits of 1,000 records and 24 KiB each. Switching off clears saved captures. Metadata has a 30-day limit and size caps. Never put private documents or personal details into test prompts.

### Customer administration

1. In **Settings → Workspace**, read **Your plan** on a limited install. Ask the operator for changes. The limits cannot be raised here.
2. Under **Your data**, choose **Download all my data** once. Wait for the export to finish and choose **Download** within 24 hours. Keep the ZIP private. It can include uploaded files and messages. One request is allowed hourly and three in any 24 hours.
3. Use **Import my unsubscribe list** only for a verified suppression file. Check the accepted, duplicate and invalid totals. Suppressions affect all projects in this install. Never upload the practice company CSV here.

## BDA

1. Open **Today**, then **Companies**. Choose the assigned company and open **Profile**. Click **Run the DNA check**. Review sources and dates.
2. Check the official application page. If the normal crawl missed it, save the public page through the extension and review it in IMT. Open **AI Qualification** and run the check. A new source can make the previous result stale.
3. Check the six criteria and two exclusions in **Reasoning**. A high score needs judgment. If a request fails, check whether any result was saved. Keep uncertain cases in review. A rejected company needs a reason.
4. After confirming fit, mark **Qualified**. For the no-send exercise choose **Give to Sales**, add a note clearly marked simulation, and leave it unowned. A handoff makes the stage Replied even without a customer email.

## Sales

1. Start in **Sales leads**. Read the handoff note, select the company and take it. Confirm the Sales owner. The BDA assignment remains unchanged.
2. Book a simulated call inside the displayed working hours. If you move it, use the latest booking. Log the simulated outcome only on the practice project. No phone call is necessary.
3. Choose **Send an offer** as the simulated result to record Proposal. Do not send any correspondence. Record a zero-value practice deal and confirm Won. For Lost, supply a reason. For Later, choose a return date.

## What you cannot do, and why

BDA and Sales cannot download workspace exports, change the plan or inspect private request history. Sales cannot qualify companies. An unassigned project stays hidden. While using View as, changes and sensitive inspection are blocked. Only the platform operator manages installation suspension and removal. A practice outcome must never be reported as actual revenue.
