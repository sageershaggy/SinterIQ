# Lead Library sandbox test guide

Acceptance test cases for the shared **Lead Library**, **company contact fields**, and the **Find contact** lane on sandbox or an isolated local test install. Read the [Lead Library team guide](user-guide.md) first for screen labels and role rules.

> **Safety rule:** Use **only** synthetic CSV fixtures and made-up companies with `.example` domains (such as **Pinecrest Precision** `pinecrest.example`, **Harbor Valley Logistics** `harborvalley.example`, **Redwood Marine** `redwoodmarine.example`, **Cedar Ridge Metal** `cedarridge.example`, and **Maple Leaf Robotics** `mapleleaf.example`). Never use real library rows, production Google Drive folders, real email addresses, or production service account keys.

---

## Sandbox setup

1. Open three isolated browser profiles signed in as **Manager** (`admin`), **BDA** (`researcher`), and **Sales** (`sales`).
2. Create two fresh active test projects:
   - **Project Alpha** — assign both the **BDA** and **Sales** accounts.
   - **Project Beta** — keep **BDA** and **Sales** unassigned (Manager only).
3. Prepare a disposable test Google Drive folder (or local test Drive fixture) containing a valid `manifest.json` and synthetic 26-column CSVs for at least one service (for example `Website Development`):
   - `Website Development/uae.csv` — at least 10 fictional companies sorted by `lead_quality` (`1` to `5`) and `priority` (`A` to `C`), with populated `company_email`, `company_phone`, `company_linkedin`, `address`, and primary contact fields.
   - `Website Development/uae_nocontact.csv` — at least 2 fictional companies with blank contact columns and test websites:
     - one test site publishing a `mailto:` email, `tel:` phone, and company LinkedIn on `/contact` (for example a disposable sandbox fixture page),
     - one test site with no email or phone (or an unreachable / `robots.txt`-blocked test site).
   - Keep a second Drive folder that is **not** shared with the test service account.
4. Keep every project mailbox disconnected so no email can leave the sandbox.
5. Check **Settings → AI → AI cost** before and after the Lead Library and Find contact runs to confirm zero AI spend from importing or website pattern scanning.

---

## Acceptance cases

Record `Pass`, `Fail`, or `Blocked` with a dated note for each case. A blank result means pending.

### 1. Settings connection and catalog refresh

| ID | Role | Steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| LL-1 | Manager | Open **Settings → Lead sources → Lead Library**. Paste malformed text (or a JSON file without an RSA `service_account` private key) into **Service account key**, enter the test Drive folder URL, and click **Connect**. | Rejected with `Paste a valid Google service account JSON key with an RSA private key.` Nothing is saved, and no key text is echoed back. | | |
| LL-2 | Manager | Paste a valid test service account JSON key and enter the URL or ID of the **unshared** Drive folder. Click **Connect**. | Connection saves the folder/account metadata and fails refresh with `The Lead Library folder is not shared with the service account, or it was moved.` Catalog remains empty. | | |
| LL-3 | Manager | Enter the URL or ID of the **shared** synthetic test folder (shared as **Viewer** with the service account) and click **Save** (or **Connect** after **Remove**). Reload the page and inspect network responses and audit history. | Shows `Key saved for <service-account-email>`, a fresh **Last refreshed** timestamp, and the **Catalog** table with exact file count, row count, and services. The JSON key is never returned in `GET /api/lead-library/settings` or audit details. | | |
| LL-4 | Manager | Temporarily remove or rename one CSV listed in `manifest.json` inside the test Drive folder (for example `Website Development/uae.csv`), then click **Refresh** in **Settings → Lead sources → Lead Library**. Restore the file and click **Refresh** again. | Refresh fails with `<file> is listed in manifest.json but missing from Drive. Finish uploading the library and refresh.` and keeps the last successful catalog visible with the warning banner. After restoring the file and clicking **Refresh**, the error clears and the catalog updates cleanly. | | |
| LL-5 | Manager | Place an extra CSV in the test Drive folder that is **not** listed in `manifest.json`, and click **Refresh**. Then remove it and refresh again. | Refresh succeeds and lists `Skipped unlisted CSV <path>` under **Warnings**. | | |
| LL-6 | BDA & Sales | Open **Settings** as BDA and as Sales, and request `GET /api/lead-library/settings` and `PUT /api/lead-library/settings`. | **Lead Library** is hidden in **Settings** for both roles, and direct API requests return `403`. | | |

### 2. Importing, roles, limits, and continuation

| ID | Role | Steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| LL-7 | Sales | Sign in as **Sales** on **Project Alpha**. Inspect the left sidebar under **Project**, navigate directly to `#projects/<alphaId>/lead-library`, and request `GET /api/lead-library/catalog` and `POST /api/projects/<alphaId>/lead-library/jobs`. | **Lead Library** is hidden in the sidebar. Direct navigation displays `Sales accounts cannot import from the Lead Library.`, and API endpoints return `403`. | | |
| LL-8 | Manager | Open **Project Alpha → Lead Library**. Choose **Project Alpha**, service `Website Development`, **With a contact**, country `UAE`, quality `1`–`4`, priority `A`–`C`, **How many** `3`, **Leave them out**, pick a **Lane** and **Assign to** the test BDA, and click **Find companies**. Review the result screen and click **Add 3 companies**. | Shows `About N companies match` before searching. Result screen displays counts (`Found 3 new companies`), **Quality breakdown**, **Preview (first 3)**, qualification cost estimate (and notes importing uses no AI), and 24-hour expiry text. Clicking **Add 3 companies** completes with `Added 3 companies`, creates 3 leads assigned to the BDA, sends one summary notice, and logs one count-only audit entry with zero AI spend. | | |
| LL-9 | BDA | As Manager, set **Settings → Lead sources → Lead Library → Companies a BDA can import per day** to `2` and click **Save daily limit**, then open **Project Alpha → Lead Library** as **BDA**. Verify visible controls, import `2` companies, delete `1` of them from **Companies**, and return to **Lead Library**. (Restore the cap to `5000` afterward.) | BDA sees only assigned active projects (**Project Alpha**, never **Project Beta**) and sees no **Lane**, **Channel**, or **Assign to** controls. **How many** shows `2 of 2 left today` and caps at `2`. After adding `2` companies — even after deleting one lead — **Lead Library** shows `0 of 2 left today`, disables **Find companies**, and a direct `POST` returns `409` (`No Lead Library allowance left today.`). | | |
| LL-10 | Manager | In **Project Alpha → Lead Library**, run a **second** search for the **same service** (`Website Development`) and the **same filters** (`With a contact`, `UAE`, quality `1`–`4`, priority `A`–`C`, **How many** `3`). Review the preview and click **Add 3 companies**. | The second search resumes from the saved cursor and returns the **next 3** rows in quality order, with zero repeats of the first 3 companies. | | |
| LL-11 | Manager | Repeat with a **changed filter** (for example tick quality `5` as well) on the same project and service. | Scan starts from the top under its own filter cursor, counts the already-imported companies under `already in this project`, and offers only remaining unimported rows. | | |

### 3. Cross-project overlaps and privacy

| ID | Role | Steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| LL-12 | Manager | Add one synthetic company from the test CSV (for example **Pinecrest Precision**, `pinecrest.example`) into **Project Beta** and mark it **Won** (or hand it off to active sales, or add its contact email to the workspace unsubscribe list). Add a second synthetic company (**Harbor Valley Logistics**, `harborvalley.example`) into **Project Beta** at stage **New**. Now run a Lead Library search on **Project Alpha** that matches both companies. | Result screen names **Project Beta** with its overlap count and lists both companies in **Companies in other projects** with their stages and badges (**Won** / **Active sales** / **Opted out** vs **Eligible**). Ticking **Include companies already in another project** shows an **Include** checkbox column for the Manager so the Manager can optionally override the protected overlap while **Eligible** overlaps are included automatically. | | |
| LL-13 | BDA | Run the same search on **Project Alpha** as **BDA** (who is **not** a member of **Project Beta**). Inspect both the screen and `GET /api/projects/<alphaId>/lead-library/jobs/<jobId>`. | **Project Beta** is never named anywhere in the UI or JSON response. The summary shows only `<N> in projects you are not part of`. No **Project Beta** rows or stages appear in **Companies in other projects**, and the BDA cannot send `overlap_exceptions` (`403`). | | |

### 4. Company contact fields, locking, erasure, and import filter

| ID | Role | Steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| LL-14 | Manager | From the finished screen of a Lead Library import (`Added N companies`), click **View imported companies**. Remove the filter chip and re-open the URL `#projects/<alphaId>/leads?library_job=<jobId>`. | **Companies** opens with the active filter chip **`Lead Library import #<jobId>`** and lists **only** the companies added by that specific import job (excluding leads from earlier imports of the same service). | | |
| LL-15 | Manager & BDA | Open one newly imported company (at stage **New** or **Assigned**). Inspect **Profile → Company contact details**, `GET /api/projects/<alphaId>/leads/<leadId>`, and CSV export. Open **Edit details**, leave all four company contact inputs blank, update **City**, and save. Then check and manually mark the company **Qualified**, and inspect **Company contact details** again. | While locked (`New` or `Assigned`), `company_email`, `company_phone`, `company_linkedin`, and `address` are blank in API JSON and CSV exports, and show **`On file`** on screen. Saving **Edit details** with blank hidden fields keeps the stored values intact. Once marked **Qualified**, all four imported company contact fields unlock and display their full values. | | |
| LL-16 | Manager or BDA | On a company with populated primary contact and company contact details, click **Remove contact** on the **Qualification** tab (or call `DELETE /api/projects/<alphaId>/leads/<leadId>/contact`). Reload the company **Profile** and inspect the API response. | Primary contact details **and** all four company contact fields (`company_email`, `company_phone`, `company_linkedin`, `address`) are cleared (`Not recorded`), `contact_status` is cleared, and any pending `contact_find_tasks` rows for that lead are deleted. | | |

### 5. Find contact lane

| ID | Role | Steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| LL-17 | Manager | Confirm **Settings → Lead sources → Lead Library → Find contact sites per hour** is greater than `0` (default `200`). Import the two synthetic website-only rows from `Website Development/uae_nocontact.csv` into **Project Alpha** using **No contact, but has a website (goes to Find contact)**. Open **Project Alpha → Companies** and click the **Find contact** toggle button. | Both companies import with status **`Finding contact`** and appear when **Find contact** is active (and stay out of the normal check queue). After the background worker finishes: the company whose test site publishes contact details has its company email, phone, and LinkedIn filled (with provenance **`Contact found on the website: /contact`**), clears `contact_status`, and leaves the **Find contact** queue. Zero AI calls are recorded. | | |
| LL-18 | Manager | Inspect the second imported website-only company (whose test site has no email/phone, is unreachable, parked, or blocks robots). | Its status changes to **`Needs AI`** with a plain reason (for example `No email or phone on 1 page`, `Site not reachable`, `The site does not allow automated reading`, or `The website is parked or under construction`). It stays visible in the **Find contact** view, uses zero AI, and shows no paid AI contact-research button. | | |
| LL-19 | Manager | In **Settings → Lead sources → Lead Library**, set **Find contact sites per hour** to `0` and click **Save hourly limit**. Import another website-only company on a new test domain. Restore the limit to `200` afterward. | While the hourly limit is `0`, the new company remains in **`Finding contact`** without fetching its website until the limit is raised above `0`. | | |

### 6. Expiry and cancel

| ID | Role | Steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| LL-20 | Manager | Start a Lead Library search and stop at the **READY** result screen without clicking **Add**. After 24 hours have elapsed (or with a controlled clock in local/sandbox test mode advancing past 24 hours from `ready_at`), reload the job and try clicking **Add** (`POST .../add`). | Job status transitions to **`EXPIRED`** (`Search result expired`), temporary candidate rows in `lead_library_candidates` are deleted, and `POST .../add` returns `409` (`This search is not ready to add.`). | | |
| LL-21 | Manager & BDA | Start a search and click **Cancel** while it is **FINDING**. Start another search, wait for **READY**, and click **Cancel** on the result screen. Also test a second BDA trying to cancel the first BDA's job via `POST .../cancel`. | Both cancelled jobs move to **`CANCELLED`** (`Search cancelled`), candidates are cleared, zero leads are added, and the starter can immediately start a new search. A BDA who did not start the job gets `403` (`Only the starter or a Manager may cancel this search.`). | | |

---

## Negative paths

| Role | Action | Expected response |
|---|---|---|
| Manager (in **View as**) | Try to connect/refresh/save the hourly or daily limit in Settings or start/add/cancel a Lead Library job | Controls are disabled on screen; direct API writes return `403`. |
| Manager or BDA | Try to start a second Lead Library job while one is already `FINDING`, `READY`, or `ADDING` | `409` — `You or this project already have an active Lead Library job.` |
| Manager or BDA | Start more than 10 Lead Library searches in one rolling hour | `429` — `Too many Lead Library searches. Try again in an hour.` |
| Manager | Trigger more than 10 Settings refreshes in 15 minutes | `429` — `Too many Lead Library refreshes. Try again in 15 minutes.` |
| Manager or BDA | Restart the app while a job is `FINDING` or `ADDING` | Job is marked `FAILED` with `The app restarted. Start the import again. Companies already added will be skipped.` Any committed 500-row chunks stay intact and are skipped on retry. |
| BDA | Request `GET /api/projects/<betaId>/lead-library/jobs/<id>` for unassigned **Project Beta** | `404` with no project or job details. |
| Manager | Request Lead Library jobs on an archived project | Archived projects are excluded from the dropdown; direct API calls fail (`409` / blocked). |

---

## Reporting issues

Record the build hash, date and time zone, role, project name, job ID, exact steps, expected result, observed result after reload, and HTTP status. Mask any test contact details in screenshots, and never include service account JSON keys, tokens, or real library rows.
