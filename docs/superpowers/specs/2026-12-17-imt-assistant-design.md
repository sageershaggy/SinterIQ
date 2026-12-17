# IMT Assistant: design

**Status:** ready for the user's approval, after review rounds with Codex. **Date:** 17 Dec 2026. **Base:** `sandbox` at `61c8398`.

## Goal
One assistant on every project page. It knows the page you are on, tells you what to do next, answers from IMT's own data and, in later releases, does the work after you confirm. Screens and chat use the same server functions, so chat can never do more than the person could do on screen.

## Decisions already made by the user
1. One general assistant with **skills** (written playbooks) and **tools** (actions). No Microsoft Agent Framework.
2. Features become shared functions used by both the screen and the assistant.
3. Built-in skills ship with IMT. Only Managers add company instructions on top, with version history. BDAs and Sales use skills but cannot edit them.
4. Everything stays generic: no industry, customer or kind of evidence is written into code, prompts or skills.
5. Lead investigation is **paused**. All features are tested locally first with the user's OpenAI key. Sandbox and then production follow only when the user is satisfied and has decided the keys.
6. Development is delegated to Codex and agy. Claude plans, reviews and integrates.

## Releases covered here
- **Release 1, Start my day.** No AI. Code finds and ranks the work. Useful with zero credits.
- **Release 2, Ask IMT.** Read-only chat. Built and tested offline with a scripted model, and shipped locked. It opens, locally first, only after a paid test that the user approves.

## How it works

```
 Panel (project pages) ── page hint: view, company id
        ├─ GET  …/assistant/brief      ranked by code, no AI
        └─ POST …/assistant/messages   one turn
                 │
            turn runner ── fixed rules + ONE skill chosen by the server
                 │            re-checks the person's access before every step
                 │            reserves budget before every AI call
                 ▼
            tools ── role AND skill check → shared server read → safe output
```

## Rules

### Ranking
Code ranks; AI never does. Counts come from complete queries that share Today's conditions, not from Today's lists, which stop at 50 rows.

| Role | Order |
|---|---|
| BDA | replies waiting; replied, to review and give to Sales; calls due; finished checks to review; first emails; brand to choose; companies to check |
| Sales | overdue calls; calls later today, with the time; companies to take; calls to book; offers waiting |
| Manager | companies waiting for Sales; replies waiting; companies with no person; the BDA whose oldest check has waited longest |

Companies that came to us come before companies we found. A company with an out-of-date check is never suggested for a first email.

### Access
- The page hint only picks the skill and the default company. The server checks the company belongs to the project first. The hint never grants access.
- Before every tool, every AI call and the final save, the server re-checks the session, account, role, membership, archive state and View as. Any change stops the turn and nothing is saved.
- An archived project hides the panel, and every assistant route answers 409 for it, reads included. A project the person cannot reach answers 404 first.
- In View as, the brief shows that person's day and chat is off.
- A project cannot be deleted while a turn is running in it (409), as with an email being sent today.

### Privacy
- IMT already sends company names and website evidence to the AI provider to qualify companies. The assistant adds only the company's stage, next step, check outcome with its website quote, the decision a person recorded with its reason, and the person's own day counts.
- It never sends the AI's stored reasoning (it can repeat private notes), contact fields, lead notes, comments, call notes, email or reply text, reviewer feedback, or evidence that came from notes or imported lists.
- Each tool has its own fixed list of output fields. Email addresses and phone numbers are masked in all text from IMT, including earlier answers.
- A record named after a person is shown to the AI as `Person's record #id`. The screen shows the real name to people allowed to see it.
- Text a person types is sent as typed. A website quote can still contain a name. The panel says both plainly.
- Chat text is never written to logs or to the request inspection screen.

### Skills
The server picks one built-in skill from the page and role before the turn. It cannot change during the turn. A tool runs only if both the role and the skill allow it.

| Skill | Used on | Tools |
|---|---|---|
| `start-my-day` | any page without its own skill | `get_my_day`, `find_companies` |
| `explain-company` | an open company | `get_company`, `get_my_day` |
| `find-companies` | Companies, Pipeline, Review queue | `find_companies`, `get_company` |

Manager additions and the training coach arrive in Release 3.

### Answers
- The check's outcome, a person's decision and a verified website quote are kept apart and labelled. With no verified quote, the tool says so.
- Links are made by the server from records the tools returned. Web addresses written by the AI stay plain text.

### Conversations
- Private to the person who wrote them, inside one project. Managers cannot read other people's.
- Stored: the person's words, the final answer, tool names and link targets (page, company id and its creation time, no names). Tool results are not stored.
- After a role change, conversations from the old role are no longer shown or used.
- Earlier messages are sent to the AI only if they used the same provider, address and model.
- A person can delete their own. Nothing is deleted automatically, but deleting a project deletes its conversations.
- A turn is saved only when it completes. On failure, the typed words stay in the box.

### Cost and limits
- Two locks. First, the server setting `IMT_ASSISTANT_CHAT=1` with the fingerprint of the provider, address and model that passed the paid test; changing any of the three locks chat again until it is tested. Second, a Manager's switch, off by default.
- Monthly token limit for the workspace, default 5,000,000. Each AI call reserves its estimated size first and settles after. It is an **estimated ceiling**: a provider may count slightly differently.
- Per turn: 8 AI calls, 12 tool runs, 4 tools per reply, 60 seconds in all.
- Per person: one turn at a time, 20 messages in 15 minutes across projects and sessions.
- One connector, for OpenAI-compatible providers such as OpenRouter. A direct Gemini connector is added only if the user chooses Google.

## Not in Releases 1 and 2
Changing anything through chat, sending email, browsing the web, reading uploads, voice, word-by-word streaming, messages IMT starts by itself, and one chat across projects.

## Success
- **Release 1:** each role sees a correct ranked day matching the real queues, every link opens the matching company or list, and no AI is called.
- **Release 2:** offline tests prove access, privacy, limits and failure handling. The paid test answers at least 18 of 20 questions correctly, passes every refusal and trick question, and invents no company, number or link.
