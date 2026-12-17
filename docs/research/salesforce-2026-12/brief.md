# Salesforce comparison: shared rules for every part

We build IMT, a small CRM for business-development teams: find companies, check them against rules
(qualification), assign them to people, reach out by email, run sequences and campaigns, book calls, hand
over to Sales, and follow the funnel. It also has an AI assistant ("Start my day" and an "Ask IMT" chat
that can prepare assignments for a Manager to confirm).

We want to learn from Salesforce Sales Cloud, Marketing Cloud (Account Engagement / Engagement / Next),
Einstein, Agentforce and the Atlas Reasoning Engine: every feature in YOUR PART (named in your own brief),
and what IMT is missing, both as a CRM and as an AI assistant.

## Research rules
- Use live web search. Prefer official sources: help.salesforce.com, developer.salesforce.com,
  salesforce.com product pages, release notes (Winter '26, Spring '26, Summer '26, Winter '27) and
  trailhead.salesforce.com. Give the real page URL for every feature (not a search redirect link).
- Be complete for your part. Include features that are standard CRM (no AI), Einstein (predictive / generative),
  and Agentforce (agents, topics, actions). Note the current name and old names (for example
  Einstein Copilot -> Agentforce Assistant, Pardot -> Account Engagement, Sales Engagement / High Velocity Sales).
- Never invent a feature. If you are not sure it exists or how it works, put it in a separate
  "Not confirmed" list with what you found.
- Note the edition or paid add-on when the source says so.

## Checking IMT
The IMT code is in the folder you are run from (read only). Start with: AGENTS.md, README.md,
docs/guides/README.md and the user guides under docs/guides/ (phase-1 .. phase-6, assistant),
docs/plans/imt-v2/plan.md, docs/plans/imt-v2/assistant-roadmap.md, then server/ and src/ to confirm.
For each Salesforce feature say whether IMT has it: Yes / Partly / No, with the file or guide that shows it.
Do not guess "No" without searching the code (grep for the idea under several names).

## Output (write it to the report file named in your brief, markdown)
1. Table: Salesforce feature | Salesforce product, object and edition | What it does (one plain line) |
   Kind (CRM / Einstein / Agentforce) | IMT today (Yes / Partly / No + evidence) |
   Value for IMT (High / Medium / Low, one reason) | Size (S / M / L) | Source URL
2. Not relevant to IMT (one line each, why).
3. Not confirmed.
4. Your top 10 ideas for IMT from this part, most valuable first, split into "CRM" and "AI assistant".
   Fit them to IMT: small teams, plain English, a person confirms every change the AI proposes.

## Hard rules
- Change nothing in the repository. Do not commit. Write only your report file.
- Do not send any IMT code, customer data, names or file contents into web searches. Search only
  for Salesforce topics.
- Plain short English. No marketing words.
