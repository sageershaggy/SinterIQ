# Sandbox testing guides

Open the [current Phase 1 test guide](test-guide.md) or the [index for all sandbox phases](../README.md). The index lists the features available by build, role instructions and test data. This replaces the interim build 4 checklist.

**13 December 2026, Sandbox build 15** (`df3cda2`). Manager, BDA and Sales exercised all seven steps in a separate QA project. Both live AI checks left contacts locked. The BDA unlocked one company by qualifying it. One fictional company reached Sales through a simulated call, then a booked call, an offer and a lost deal. Editing the second company invalidated its earlier check. No email or real call went out. First-send brand locking and human sign-off are still pending.

[QA report and acceptance coverage](qa-report.md)

## Quick checks

- **Manager** — Find **View as** at the top right (`Manager | BDA | Sales`). Confirm that viewing another role is read-only, then return to your own view.
- **BDA** — Open a new or assigned company (now arranged in four tabs: **Profile**, **Outreach**, **Qualification**, **Activity**). Check that email and phone stay hidden until qualification.
- **Sales** — Open **Sales leads** and confirm there are no qualification or outreach email controls.

Use the [Phase 1 team guide](user-guide.md) and [fictional companies](test-companies.csv). Never share passwords, mailbox details, or existing customer/project data. Do not send real mail or place calls.
