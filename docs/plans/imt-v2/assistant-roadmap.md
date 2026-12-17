# IMT Assistant: roadmap

**Status:** Releases 1, 2 and Assign with Confirm built. [Design](../../superpowers/specs/2026-12-17-imt-assistant-design.md) · [Detailed plan for Releases 1 and 2](../../superpowers/plans/2026-12-17-imt-assistant-releases-1-2.md) · [Assign with Confirm plan](../../superpowers/plans/2026-12-17-imt-assistant-confirm-assign.md)

A comparison with Salesforce Agentforce and the phases it suggests are in [research/salesforce-2026-12](../../research/salesforce-2026-12/README.md) (18 Dec 2026, waiting for the user's choice).

Each release is useful alone, is tested on the user's computer first with their OpenAI key, and ends with a team guide and a test guide. Sandbox and then production follow only when the user is satisfied and has decided the keys. The user approves each one before the next starts. Later releases get their own detailed plan once the one before has been used.

| Release | What people get | Paid AI | Can start when |
|---|---|---|---|
| **1. Start my day** | Panel with the most important work, why, and a link to it | No | Built |
| **2. Ask IMT** | Questions about companies and the day | Only to unlock | Built |
| **Assign with Confirm** | Manager asks chat to assign unassigned companies, checks the card, and presses Confirm (moved to the front and built) | Only to unlock | Built |
| **3. Coach and draft rules** | Training coach, Manager skill additions, and saving draft rules using the confirm step | Yes | Assign with Confirm accepted |
| **4. Build training** | Upload or describe → draft → fix gaps → confirm → publish → next steps | Yes | Release 3 accepted |
| **5. Companies** | Find, import, map columns, spot duplicates, start checks | Yes | Release 4 accepted |
| **6. Contact and Sales** | Draft emails, log calls, give to Sales, prepare calls and offers | Yes | Release 5 accepted |
| **7. For each IMT customer** | Own skill additions, limits and use report per installation | Depends | First outside customer agreed |
| **Separate track: lead investigator** | AI opens the pages that could prove each rule, follows links, reads PDFs | Yes | **Paused** until provider and budget are chosen |

## The confirm step (built with Assign)
Moved to the front and built first for Manager company assignments. The assistant saves a proposal with the exact change. The person sees the company or list and who gets it. A separate **Confirm** button, which the AI cannot press, re-checks role, project, company state, person access and 15-minute expiry, then makes the change once. Every later release that changes anything uses it.

## Notes per release
- **3 and 4:** one idea should become one rule. The coach points out duplicates and split-up rules. Marking must-haves changes scoring, so the user decides that first. Publishing always has its own confirmation.
- **5:** the confirmation shows the exact company count and estimated AI cost.
- **6:** the assistant drafts and a person sends. Every current gate stays: qualified first, brand, mailbox, do-not-contact list, daily limit and the Sales video-reply rule.

## Lead investigator (paused)
- The user chose Claude Haiku 5.5 for it. It must read PDFs. Proof on a related company's site goes to review and names that company.
- Test on 17 Dec 2026, 18 companies, one run each: `google/gemini-3.1-flash-lite` and `anthropic/claude-haiku-5.5` gave the same verdict on 16, at about $0.007 a company each; `anthropic/claude-sonnet-5.5` completed 4 before credits ran out. This is indicative only: agreement is not accuracy, and not every verdict was checked by hand. Results are kept outside the repository because most of the companies come from a customer project.
- It can start any time after Release 2, because it reuses the connector, budget and access checks.

## Always off limits in chat
Passwords, API keys, accounts and roles, deleting projects or companies, changing limits, and sending an email without a person pressing send.

## Decisions for the user
1. OpenAI model and test amount, before the Release 2 local test. Provider, keys and monthly budget for sandbox and production, before deployment.
2. Whether must-have rules change the score, before Release 4.
3. When to restart the lead investigator.
