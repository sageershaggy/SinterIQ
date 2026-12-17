# IMT Assistant Team Guide

The **Assistant** panel sits on every active project page. Inside it are two tools:

- **Start my day** — a ranked list of what needs your attention next. It uses no AI and spends zero AI credits.
- **Ask IMT** — a chat that answers questions about the current project from IMT's own records, and lets a Manager prepare company assignments to confirm. Chat changes nothing by itself; only a Manager pressing **Confirm** does. It is shipped locked and uses AI credits only when unlocked after testing and turned on by a Manager.

---

## How to open and use the Assistant

1. Open any active project page (**Today**, **Companies**, **Pipeline**, **Inbox**, **Calls**, **Sales leads**, **Training**, or a company page).
2. Click **Assistant** in the top bar (near the top right).
3. The **Assistant** panel opens with **Start my day** at the top and **Ask IMT** below it.
   - Your top three priorities are numbered **1** to **3**. If you have more than three, the rest appear under **More (`<n>`)**. Click **More** to expand them.
   - Click **Open** to go straight to a company's **Profile** page, or **Show** to open the matching list.
   - When an item names one company and more are waiting behind it, the reason ends with **`<n> more like this.`**
   - When you send a message or open a past conversation in **Ask IMT**, **Start my day** hides so you have room to read the conversation. Click **New** to bring **Start my day** back above an empty chat.
4. Click **X** (`Close Assistant`) or press **Escape** to close the panel. IMT remembers whether you left it open in this browser for your account.

### Layout and updates

- **Wide screens (900 px and up):** The panel sits on the right side of the page (380 px wide) so you can keep working beside it.
- **Phones and narrow screens (below 900 px):** The panel opens full-screen. Clicking a link closes the panel automatically unless you have unsent text typed in the chat box.
- **Automatic refresh:** **Start my day** updates whenever you open the panel, switch projects, change **View as**, or save changes on the page.
- **Where it does not appear:** The **Assistant** button is hidden on **Projects**, **Settings**, **Finish setup**, and archived projects.
- **If loading fails:** **Start my day** shows **`Could not load your day.`** with a **Retry** button. **Ask IMT** shows **`Could not load chat.`** with a **Retry** button.
- **Companies that came to us first:** Both **Today** and **Start my day** put companies that came to us ahead of companies we found, oldest first, in unassigned and check queues.

---

## Start my day: Manager

Your **Start my day** list shows where work is waiting across the current project, in this order:

1. **Companies waiting for Sales** — **`<Company> needs a Sales person`** or **`<n> companies need a Sales person`** (`Nobody in Sales has taken them.`). Click **Show** to open **Sales leads** on the **New** tab.
2. **Replies waiting** — **`Answer 1 reply`** or **`Answer <n> replies`** (`People are waiting for an answer.`). Click **Show** to open **Inbox**. This counts every waiting reply in the project, including archived companies, so a real reply is never hidden.
3. **Companies with no person** — **`Assign 1 company`** or **`Assign <n> companies`** (`Nobody is working on them.`). Click **Show** to open **Companies** filtered to unassigned companies at stage **New**.
4. **Oldest check waiting** — **`<Name> has 1 company to check`** or **`<Name> has <n> companies to check`** (`The oldest has waited since <date>.`). Click **Show** to open **Companies** filtered to that BDA at stage **Assigned**.

### Empty project and View as

- If the project has no active companies yet, **Start my day** says **`Add your first companies to get started.`**
- If nothing is waiting, it says **`You are all caught up.`**
- When you turn on **View as** for a BDA or Sales teammate, the panel heading changes to **`<Name>'s day`** and shows that person's ranked list for the current project. Chat is turned off in **View as** and shows **`Chat is unavailable while viewing as someone else.`**

---

## Start my day: BDA

Your **Start my day** list shows only your own work in the current project, in this order:

1. **Replies waiting** — **`Answer 1 reply`** or **`Answer <n> replies`** (`People are waiting for an answer.`). Click **Show** to open **Inbox**. Only waiting replies on your companies are counted (archived companies included).
2. **Replied companies to give to Sales** — **`Review <Company>'s reply`** (`If they are interested, give them to Sales.`). Click **Open** to open the company.
3. **Calls due** — **`Make 1 call`** or **`Make <n> calls`** (`Due today or late.`). Click **Show** to open **Calls**.
4. **Finished checks needing your decision** — **`Decide on <Company>`** (`The check is finished and needs your decision.`). Click **Open** to open the company and mark it **Qualified** or **Not a fit**.
5. **Ready for the first email** — **`Send the first email to <Company>`** (`Qualified and ready to contact.`). Click **Open** to open the company. Only companies with a current Qualified check, a chosen brand, and no earlier email appear here.
6. **Brand needed before the first email** — **`Choose a brand for <Company>`** (`It is needed before the first email.`). Click **Open** to open the company and choose its brand.
7. **Companies to check** — **`Check <Company>`** (`Next on your list.`). Click **Open** to open the next company to check. Companies that came to us come first.

### Good to know for BDAs

- A company whose check is out of date never appears under **Send the first email** or **Choose a brand**.
- Counts cover your complete queues, even when you have more than 50 companies waiting.
- When nothing is waiting, **Start my day** says **`You are all caught up.`**

---

## Start my day: Sales

Your **Start my day** list shows your booked calls and Sales pipeline work in the current project, in this order:

1. **Overdue booked calls** — **`Call <Company>`** (`This was booked for <time>.`, or `<date>, <time>.` if booked on an earlier day). Click **Open** to open the company.
2. **Booked calls later today** — **`Call <Company> at <time>`** (`Booked for today.`). Click **Open** to open the company.
3. **Unclaimed companies to take** — **`Take <Company>`** (`No Sales person has them yet.`). Click **Show** to open **Sales leads** on the **New** tab.
4. **Your companies waiting for a booked call** — **`Book a call with <Company>`** (`Given to you and not booked yet.`). Click **Show** to open **Sales leads** on your **Schedule** tab.
5. **Your offers waiting for an answer** — **`Follow up the offer to <Company>`** (`Waiting for an answer.`). Click **Show** to open **Sales leads** on your **Offer** tab.

### Good to know for Sales

- Call times are shown in your browser's time zone.
- A booked call stays on the list of the Sales person booked to make that call, even if the hand-off is reassigned to someone else.
- When nothing is waiting, **Start my day** says **`You are all caught up.`**

---

## Ask IMT

**Ask IMT** lets Managers, BDAs, and Sales ask plain-English questions about the active project. Chat changes nothing by itself; a Manager can also prepare an assignment card and press **Confirm** to assign unassigned companies.

### When chat is locked or off

If chat has not been unlocked on the server or turned on by a Manager, the panel shows **`The assistant is not switched on yet.`** **Start my day** continues to work normally above it.

### Asking a question

1. Under **Ask IMT**, click one of the suggested questions or type your own question (up to 4,000 characters).
   - Suggested questions appear when the conversation is empty and the box is blank, and they match the page you are on:
     - **On a company page:** `What is next for this company?`, `What did the check find?`, `What proof is missing?`
     - **On Companies, Pipeline, or Review queue:** `Which companies are assigned to me?`, `Which companies are qualified?`
     - **On other project pages (such as Today, Inbox, Calls, Sales leads, or Training):** `What should I do first today?`, `Which companies have calls due?`
2. Click **Send** or press **Enter** (**Shift+Enter** adds a new line).
3. While IMT looks up records and prepares an answer, the panel shows **`Looking…`**
4. Directly under the box, IMT reminds you: **`AI can be wrong. Check before you act. What you type, and website quotes that may include names, are sent to the AI provider.`**

### Reading answers and links

- IMT matches your question to the page you are on: on a company page it reads that company (and your day), on **Companies** / **Pipeline** / **Review queue** it searches companies and reads details, and on other pages it checks your day and searches companies.
- Answers keep three things clearly labelled and separate: the company check's outcome, any decision a person recorded, and verified website quotes. When no verified quote was saved, IMT says so.
- Clickable company links below an answer are built by IMT itself from the records it actually read. Any web address written inside the AI's text stays plain text.
- If the AI provider fails or times out, IMT shows **`The assistant could not answer. Your message was not lost. Try again.`** Your typed text stays in the box and nothing is saved to the conversation.

### Assign companies from chat (Manager)

Only a **Manager** can assign companies from chat, and not while using **View as**. **BDAs and Sales cannot do this.**

Chat never changes anything by itself. When a Manager asks to assign companies, chat prepares an assignment card and nothing changes until the Manager presses **Confirm**.

- **Example sentences:**
  - `Give this company to whoever is free in Sales`
  - `Assign this company to Sami`
  - `Assign all unassigned companies to BDAs`
- **Only companies nobody has:** Chat only assigns companies that nobody has yet (active unassigned companies at stage **New** or **Assigned** for BDA work, or unclaimed active Sales hand-offs that are not Won, Lost, or waiting for a later day). Moving a company from one person to another stays on the IMT screens.
- **Up to 50 companies:** Each card handles **1 to 50 companies** (at most one card per answer). If more than 50 companies are waiting in the queue, the card takes the first 50 and shows **`<n> more is left out.`** or **`<n> more are left out.`**
- **What "free" means:** "Free" means the eligible project member (an active BDA for BDA work, or an active Sales person for Sales — never a Manager) with the **fewest open companies**. When assigning several companies, IMT counts each company before placing the next, and breaks ties by name.
- **Using a person's name:** A full name works, and a first name works when only one eligible person on the project has that name. IMT never sends colleagues' names to the AI provider — only a name you typed in your message.
- **What the card shows:**
  - Heading (**`BDA assignment`** or **`Sales assignment`**) and **`Currently unassigned`**.
  - For **one company**: the sentence **`Give <Company> to <Person> (<n> open companies)`** and a **Someone else** list so you can pick another eligible person before confirming. The list is shown only when somebody else can take the work. (If two eligible people share the same name, their `#<id>` number is shown too.)
  - For **several companies**: one group per person showing their open company count and their company names. There is no **Someone else** list for a group — click **Cancel** and ask again to change it.
- **Confirm and Cancel:** Click **Confirm** to make the assignment once, or **Cancel** to drop it without changing anything.
- **Done and Next:** After you click **Confirm**, the card shows **`Done`**, refreshes the page, and shows **`Next`** with a link to the top waiting item in your day (or **`Nothing else is waiting.`** when your day is empty).
- **15-minute limit:** Every card expires after **15 minutes**. If it expires, or if someone else assigns a company or a chosen person loses access before you press **Confirm**, nothing changes and the card tells you to ask again.

### Conversations

- **Private to you:** Conversations stay inside one project and belong only to the person who wrote them. Even a Manager cannot read another person's conversations.
- **Viewing past conversations:** Click **Conversations** beside **Ask IMT** to open your list (or **`No conversations yet.`** when empty). Click **Older conversations** or **Older messages** to load earlier history.
- **Starting fresh:** Click **New** to start a new conversation and show **Start my day** again.
- **Deleting:** Click the trash icon beside a conversation to delete it permanently (**`Delete this conversation? This cannot be undone.`**). Nothing is deleted automatically, except when an entire project is deleted.
- **Moving between pages:** Opening a different company starts a new conversation while keeping any unsent text in the box. Switching to another project clears both the conversation and any unsent text.
- **Role changes:** If your role changes, conversations from your old role are no longer shown or used.
- **Model changes:** Earlier messages in a conversation are sent as context (up to the last 12 messages) only when they used the same AI provider, address, and model.

---

## Manager settings (`Settings → Assistant`)

Only Managers see the **Assistant** section in **Settings** (directly below **AI provider**). BDA and Sales accounts never see it.

- **Status badge and message:** Shows **`On`**, **`Off`**, or **`Locked`**, along with one plain sentence:
  - **`Chat is locked on this server.`** — the server chat lock is closed.
  - **`Chat needs an OpenAI-compatible provider. Choose one under AI provider.`** — the selected AI provider is not OpenAI-compatible.
  - **`Add an AI key first.`** — no AI provider key is saved.
  - **`This model has not passed the chat test yet, so chat stays locked.`** — the provider, address, or model changed or has not passed the chat test yet.
  - **`Chat is ready. Turn it on for your team.`** — unlocked and ready to switch on.
  - **`Chat is on.`** — active for team members in active projects.
- **Summary cards:** Show **`Tokens used this month`** (`of <limit> tokens`) and **`Provider and model`**.
- **Enable assistant chat:** Switch to turn chat on or off for your team. The switch can only be changed when chat is unlocked and tested.
- **Monthly token limit:** Sets the shared workspace ceiling for each UTC month (default **5,000,000** tokens; allowed range **10,000** to **100,000,000**). Click **`Save assistant settings`** to save (`Assistant settings saved.`).
- **Stale edit protection:** If another Manager saved changes first, IMT shows **`This record changed in another session. Refresh before saving.`** with a **Refresh** button.

---

## Privacy: what is sent to the AI provider and what is hidden

**Start my day** never sends anything to an AI provider. When you send a message in **Ask IMT**, IMT controls what leaves the server:

### Sent to the AI provider

- The text you type into **Ask IMT** (sent as typed), plus up to 12 recent messages from the same conversation (up to 24,000 characters) if they used the same AI provider, address, and model.
- Your role (Manager, BDA, or Sales), today's local date, and the open company's ID number (if you are on a company page).
- From IMT's records, only fixed safe fields:
  - Company name, city, country, industry, website domain, stage, brand, next step, and whether the owner is `you`, `someone else`, or `nobody`.
  - The company check's recommendation, score, whether it is current, date checked, each rule's outcome, and its verified website quote and page address (without query parameters).
  - Any decision a person recorded (Qualified, Not a fit, or review) and its reason.
  - Your own day queue counts and priority items.

> **Be careful what you type:** Your own words are sent as typed, and a verified website quote can still contain a name published on that website. Never paste passwords, API keys, or private customer details into chat.

### Always hidden and never sent

- **Contact details:** Contact names, email addresses, phone numbers, and researched contacts are never sent. Any email address, phone number, or link found inside IMT text (including earlier assistant replies) is replaced with `[redacted]`.
- **Records named after a person:** Sent to the AI as `Person's record #<id>` with no website domain and the person's name masked in all text fields. Authorised team members still see the real name on screen in IMT.
- **Teammates' names:** The AI only sees `you`, `someone else`, `nobody`, or `One BDA` — IMT never sends a colleague's name to the AI provider unless you typed it in your message.
- **Private workspace text:** Lead notes, team comments, call notes, email and reply text, reviewer feedback, and evidence from notes or imported lists are never sent.
- **Stored AI reasoning:** The AI's earlier qualification reasoning is never sent, because it can repeat private notes.
- **Logs and Request history:** Chat messages are never written to server logs or shown on **Settings → Request history**.

---

## Limits and safeguards

- **Monthly workspace token limit:** Shared across all projects for each UTC month (default 5,000,000 tokens; estimated ceiling — a provider may count slightly differently). Deleting a project does not give used tokens back. When reached, chat stops for everyone with **`The assistant has reached this month's limit.`** and resets next month.
- **Messages per person:** Up to **20 messages in 15 minutes** per account across all projects and sessions (**`You can send 20 messages in 15 minutes.`**), and **one answer at a time** (**`Wait for the current answer.`**).
- **Per question:** Up to 4,000 characters per message and up to 60 seconds to answer (at most 8 AI calls, 12 tool lookups, and 4 tools per reply).
- **Live access checks:** Before every lookup, every AI call, and saving the answer, IMT re-checks that you are still signed in with the same role and project access, that the project is not archived, and that **View as** has not started. If anything changes mid-answer, IMT stops immediately, saves nothing, and shows **`Your access changed. Reload the page.`**
- **Deleting a project:** A project cannot be deleted while someone is receiving an answer in it (**`The assistant is answering in this project. Try again in a minute.`**).

---

## What the Assistant cannot do

- **Start my day** uses no AI and never spends AI credits. **Ask IMT** uses AI only when unlocked, turned on by a Manager, and you send a question.
- **Start my day** changes nothing. **Ask IMT** changes nothing by itself — only a Manager pressing **Confirm** on an assignment card assigns unassigned companies. A company given to a BDA moves from **New** to **Assigned**, as on the screens. Chat can never move a company from one person to another, edit a company, change any other stage, mark a company **Qualified** or **Not a fit**, choose a brand, hand over to Sales, book or log a call, send an email, start a sequence, run a check, or change settings.
- **Ask IMT** cannot browse the web, read uploaded documents, or see companies in other projects (each conversation belongs to one project).
- There is no voice input, no word-by-word streaming, and IMT never starts a chat message by itself.
- The Assistant shows only projects your account is allowed to reach, and stays hidden on archived projects.
- For step-by-step verification checks, see the [Test guide](test-guide.md).
