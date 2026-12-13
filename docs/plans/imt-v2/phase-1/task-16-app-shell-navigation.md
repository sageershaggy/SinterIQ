# Task 1.16: App shell and navigation from the v2 mock-up (per role)

**Phase:** 1 · **Depends on:** 1.10 (Today), 1.12 (View as), 1.14 (DNA view) merged · **Size:** L (4–5 days)
**Implementer:** agy, reviewed by Claude against the mock-up side by side
**Plan:** [plan.md](../plan.md) §4 (the target layout); mock-up `docs/design/imt-prototype/IMT-prototype.html`

## Why
The features follow the v2 mock-up, but they live inside the old shell: "innovista RESEARCH AI",
a project library as home, a two-item sidebar and a project switcher top right. The team should
open IMT on **Today** and see **only the pages their role uses**, the way the mock-up shows it.
This also keeps testing focused on the phase work without hiding code on the sandbox branch.

## What exists today
- Shell and sidebar: `src/App.tsx` (about 1,260 lines). Nav groups and the role filter:
  `shared/project-nav.ts` (`visibleNavGroups(role)`, `switchProjectHash`). Routes in
  `src/navigation.ts`.
- Today page: `src/Today.tsx` (task 1.10). Sales leads: `src/SalesLeads.tsx` (task 1.9).
  View as: task 1.12.
- Mock-up shell: search the file for `renderSidebar`/`navLink` and `personas`. It has:
  - **Workspace items:** Today, Projects, Settings.
  - **Project items:** the project picker, then the role's list.
  - **Bottom left:** "View as" (Manager only), "Search or jump to… Ctrl K", and the account card.

## What changes

### Navigation per role (exact order and wording from the mock-up)

| Role | Workspace | Project items |
|---|---|---|
| Manager | Today · Projects · Settings | Companies · Campaigns · Signals · Pipeline · Sequences · Inbox · Calls · Sales leads · Training |
| BDA | Today · Projects · Settings | Companies · Campaigns · Signals · Pipeline · Sequences · Inbox · Calls · Training |
| Sales | Today · Projects · Settings | Sales leads · Calls · Companies · Pipeline |

- Badges as in the mock-up: Inbox waiting replies, Calls due today, Sales leads new.
- Every page that exists today and is not in this list (for example Overview, Activity,
  Mailbox, Review, Discovery, Research log) is reachable from a **"More"** item at the end of
  the project list, for the roles that may already open it. Nothing is deleted. Each page's
  server access stays exactly as it is.
- **Home is Today** for every role. "Projects" is the project library that the app opens on today.
- The project picker sits at the top of the project section, as in the mock-up, and replaces the
  top-right switcher. Its behaviour (`switchProjectHash`) is unchanged.
- Keep the Manager-only "View as" switch at the top right, as requested on 13 Dec and shipped in sandbox build 7. Keep search and the account card at the bottom left. The navigation scrolls independently on ordinary screens.
- **Brand in the UI:** the "IMT" mark and the page titles "IMT — <page>". The full rename of the
  repository, Docker and Jenkins stays in task 0.4.

### Server
None, except: if a nav badge needs a count that no route returns yet, add a read-only count
to an existing route the role can already call. Never widen access.

### Access rules
The sidebar only chooses what to **show**. Every route keeps its own role check; the Sales
deny-by-default guard is unchanged. Hiding a page is never a security control.

## Tests (write these first)
1. `tests/project-nav.test.ts`: `visibleNavGroups` returns the exact items and order in the
   table for admin, researcher and sales; "More" lists only pages the role may open.
2. Home: after sign-in each role lands on Today (unit test on the start route).
3. `switchProjectHash` keeps the current page when it exists for the role, otherwise goes to the
   role's first project item.
4. Browser check (headless Chrome against the dev server, script in the REPORT): each role's
   sidebar matches the table; zero console errors; no horizontal overflow at 1440, 1024 and 390.

## Acceptance
- [ ] Each role sees exactly the mock-up's items, in order, with badges.
- [ ] Today is the home page; Projects is the library.
- [ ] Older pages are under "More", and nothing was deleted.
- [ ] Side-by-side screenshots (mock-up vs app) for Manager, BDA and Sales are in REPORT.md.
- [ ] `npm run lint`, the tests (`--test-concurrency=4`) and `npm run build` pass.

## Out of scope
Colours, fonts and the card styling (task 1.17); the repository rename (0.4).

## Open questions
None.
