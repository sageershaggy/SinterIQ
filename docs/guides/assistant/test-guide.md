# IMT Assistant Test Guide

Use these numbered checks to test **Start my day** across Manager, BDA, and Sales accounts. See the [Team guide](user-guide.md) for what each role sees on screen.

> **Safety rule:** Use fictional company names and test projects only (such as `North Demo Co`, `East Sample Ltd`, or `West Example Inc`). Never send real emails, make real calls, or put passwords or keys in test notes.

---

## Setup

1. Open three separate browser profiles: one signed in as **Manager**, one as **BDA**, and one as **Sales** (for example `sb-manager`, `sb-bda`, and `sb-sales` on sandbox).
2. Assign the **BDA** and **Sales** accounts to one active test project (**Project A**). Keep a second project (**Project B**) where neither account is assigned.
3. No AI provider key is needed for any check below.

---

## Numbered checks

### Priority order on Today (1.2)

| # | Role | Steps | Expected result | Pass / Fail |
|---|---|---|---|---|
| 1 | Manager | In **Project A**, add two found companies at stage **New** (unassigned) and two companies that came to us (via a campaign form or manual inquiry) at different times, also unassigned. Open **Today** and check the unassigned list. | Both companies that came to us appear before the found companies, with the older inbound company first. The found companies follow in normal queue order. | |
| 2 | BDA | Assign two found companies and two companies that came to us (recorded at different times) to the BDA at stage **Assigned**. Open **Today** as the BDA and inspect the check list. | Both companies that came to us appear before the found companies, with the older inbound company first. The found companies follow by assignment date, then order added. | |
| 3 | Manager & BDA | Add more than 50 unassigned companies and more than 50 assigned companies (for example 55 of each), including at least one company that came to us added last. Open **Today** as Manager and BDA. | The company that came to us still appears at the top of both **Today** lists even though each list shows at most 50 rows. | |

### Complete queue counts (1.3)

| # | Role | Steps | Expected result | Pass / Fail |
|---|---|---|---|---|
| 4 | BDA | Assign 60 companies to the BDA at stage **Assigned**: 55 with a finished current check and 5 without a check. Open **Assistant** and compare with **Today**. | **Assistant** shows `Decide on <Company>` with `54 more like this.` (55 total) and `Check <Company>` with `4 more like this.` (5 total). The sum (60) matches **Today**'s waiting total even though **Today** lists only 50 rows. | |
| 5 | BDA | Take a company at stage **Qualified** with a current check and a brand (and one without a brand). Edit a company detail or publish a new training version so both checks go out of date. Open **Assistant**. | Neither company appears under `Send the first email to ...` or `Choose a brand for ...`. | |
| 6 | BDA | Take a company at stage **Qualified** with a current check that already had an earlier email sent (or in progress). Open **Assistant**. | The company does not appear under `Send the first email to ...` or `Choose a brand for ...`. | |
| 7 | Sales | Book one call for yesterday (or earlier today before now) and one call for later today in the Sales person's name. Open **Assistant**. | Overdue calls and later-today calls appear as two separate items: `Call <Company>` (`This was booked for ...`) first, then `Call <Company> at <time>` (`Booked for today.`). | |
| 8 | BDA & Manager | Have waiting replies in **Inbox** for BDA 1 (including one archived company) and for BDA 2. Open **Assistant** and **Inbox** as BDA 1, BDA 2, and Manager. | Each BDA's `Answer <n> replies` count matches their own **Inbox** waiting list (archived company included). Manager's count equals the combined waiting total. The archived company is not counted in any other Assistant queue. | |
| 9 | Manager & BDA | Add unassigned companies, assigned companies, and waiting replies in **Project B**. Open **Project A** and check **Assistant**. | Nothing from **Project B** changes any count or item in **Project A**. | |
| 10 | Manager, BDA & Sales | Create a fresh project with zero active companies (optionally add one archived company). Assign BDA and Sales, then open **Assistant** in each role. | Manager sees `Add your first companies to get started.` BDA and Sales each see `You are all caught up.` | |
| 11 | Manager, BDA & Sales | Compare the counts shown in **Assistant** with the matching queue totals on **Today** for the same project and person. | Every shared queue total matches **Today** exactly. | |

### Ranking, wording, time zones, and links (1.4)

| # | Role | Steps | Expected result | Pass / Fail |
|---|---|---|---|---|
| 12 | BDA | Create at least one waiting item in each of the 7 BDA queues (waiting reply, replied not yet handed off, call due today, finished check at Assigned, Qualified with brand and no email, Qualified without brand and no email, unchecked Assigned). Open **Assistant**. | Top 3 are: 1. `Answer ...`, 2. `Review <Company>'s reply`, 3. `Make ... call(s)`. Clicking **More (4)** reveals: 4. `Decide on ...`, 5. `Send the first email to ...`, 6. `Choose a brand for ...`, 7. `Check ...`. | |
| 13 | Sales | Create at least one item in each of the 5 Sales queues (overdue call, later-today call, unclaimed hand-off, owned unbooked hand-off, owned offer). Open **Assistant**. | Top 3 are: 1. `Call <Company>` (overdue), 2. `Call <Company> at <time>`, 3. `Take <Company>`. Clicking **More (2)** reveals: 4. `Book a call with ...`, 5. `Follow up the offer to ...`. | |
| 14 | Manager | Create at least one item in each of the 4 Manager queues (unclaimed hand-off, waiting reply, unassigned New company, BDA with an unchecked Assigned company). Open **Assistant**. | Top 3 are: 1. waiting for Sales, 2. waiting replies, 3. unassigned companies. Clicking **More (1)** reveals 4. `<BDA> has <n> company/companies to check` (`The oldest has waited since <date>.`). | |
| 15 | Manager, BDA & Sales | Check each queue with 1 item and then with 2 or more items. | Singular wording (`Answer 1 reply`, `Make 1 call`, `<Company> needs a Sales person`, `Assign 1 company`, `<BDA> has 1 company to check`) switches cleanly to plural (`Answer 2 replies`, `Make 2 calls`, `2 companies need a Sales person`, `Assign 2 companies`, `<BDA> has 2 companies to check`). Company items with more than 1 waiting add `<count-1> more like this.` to the reason. | |
| 16 | BDA | Create an assigned company named `North <"Demo"> Co` and open **Assistant**. | The name displays as plain text (`Check North <"Demo"> Co`) with no broken HTML or script behavior. | |
| 17 | Sales | Set the browser time zone to `Asia/Dubai` (UTC+4). Book a call for later today and one missed on an earlier day. Open **Assistant**. | Both the later-today call time (`Call <Company> at HH:MM`) and the overdue day and time (`This was booked for <day>, HH:MM.`) match Dubai local time. | |
| 18 | Manager, BDA & Sales | Click every **Open** and **Show** button across all three roles. | Every **Open** button opens that exact company's **Profile** tab. Every **Show** button opens the matching list (**Inbox**, **Calls**, the right **Sales leads** tab, or filtered **Companies**) containing every company counted in that item. | |
| 19 | Sales | As Sales person A, book a call on a company. Then have the Manager reassign that company's Sales hand-off to Sales person B. Open **Assistant** as Sales person A. | The booked call still appears for Sales person A, and clicking **Open** opens that company. | |

### Access rules and zero AI calls (1.5)

| # | Role | Steps | Expected result | Pass / Fail |
|---|---|---|---|---|
| 20 | Signed out | In a private window (not signed in), request `/api/projects/<projectAId>/assistant/brief`. | Server returns HTTP `401`. | |
| 21 | BDA & Sales | Signed in as BDA and then as Sales, request `/api/projects/<projectBId>/assistant/brief` for unassigned **Project B** (test both active and archived). | Server returns HTTP `404` in both cases. | |
| 22 | Manager, BDA & Sales | Archive a disposable test project (with BDA and Sales assigned). Visit the project and request `/api/projects/<id>/assistant/brief`. | The **Assistant** button is hidden on screen, and direct requests return HTTP `409` for Manager, assigned BDA, and assigned Sales (and `404` for anyone unassigned). | |
| 23 | BDA & Sales | Signed in as BDA and then as Sales, request `/api/projects/<projectAId>/assistant/brief?person=<managerId>`. | Server returns HTTP `403`. | |
| 24 | Manager | As Manager, request `/api/projects/<projectAId>/assistant/brief?person=<bdaId>`, then test `?person=bad` and `?person=999999` (or an unassigned person's ID). Also turn on **View as** for that BDA. | `?person=<bdaId>` and **View as** both return that BDA's exact counts; invalid or unassigned `person` values return HTTP `400`. | |
| 25 | Manager, BDA & Sales | Remove or leave blank any AI provider key, then open **Assistant** across all three roles. Check **Settings → AI cost** (as Manager). | **Assistant** loads normally for every role and records zero AI calls or cost. | |

### Assistant panel behavior (1.6)

| # | Role | Steps | Expected result | Pass / Fail |
|---|---|---|---|---|
| 26 | Manager, BDA & Sales | Visit **Today**, **Companies**, **Pipeline**, a company page, **Projects**, **Settings**, and **Finish setup** (Manager). | The **Assistant** button appears in the top bar on all active project pages and is hidden on **Projects**, **Settings**, and **Finish setup**. | |
| 27 | Manager, BDA & Sales | Set the browser width to `1440 px`, then `1024 px`. Open **Assistant**. | The panel opens as a 380 px right column beside the main page with no sideways scroll. | |
| 28 | Manager, BDA & Sales | Set the browser width to `390 px` (phone width). Open **Assistant**, then click **Open** or **Show**. | The panel opens full-screen with no sideways scroll, and clicking a link navigates and closes the panel automatically. | |
| 29 | BDA | Use keyboard only: tab to **Assistant** and press **Enter**; on narrow width press **Tab** repeatedly; press **Escape** to close (test on both wide and narrow widths). | On narrow width, **Tab** stays inside the open panel. Pressing **Escape** closes the panel and returns focus to the **Assistant** button. | |
| 30 | Manager & BDA | Open **Assistant** as Manager and reload the page. Sign out, sign in as BDA in the same browser, and check whether the panel starts closed until BDA opens it. | Open state is remembered per account in `localStorage`. | |
| 31 | Manager | Turn on **View as** for a BDA or Sales teammate and open **Assistant**. Then click **Back to my view**. | While in **View as**, the heading reads **`<Name>'s day`** and displays that teammate's ranked items. Returning to Manager view switches the heading back to **`Start my day`**. | |
| 32 | Manager | Throttle network speed in browser developer tools (for example Slow 3G), open **Assistant**, and immediately switch to a different project or company while the first request is still loading. | The older request is cancelled or ignored; the panel shows only the newly selected project's day. | |
| 33 | BDA | Keep **Assistant** open, complete the top item (for example mark a finished check **Qualified** or assign a company), and watch the panel. | The panel refreshes automatically and removes or updates the completed item. | |
| 34 | BDA | Block `/assistant/brief` in browser developer tools (or go offline briefly), open **Assistant**, then unblock it and click **Retry**. | While blocked, the panel displays **`Could not load your day.`** with a **Retry** button. Clicking **Retry** after unblocking loads the list cleanly. | |
