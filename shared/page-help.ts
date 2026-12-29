import type { View } from './project-nav';
import type { Role } from './roles';

export interface PageHelpGuide {
  label: string;
  href: string;
}

export interface PageHelpEntry {
  title: string;
  /** Short one-line description shown on nav and sub-nav hover and keyboard focus. */
  short: string;
  /** Plain-English summary of what this page or section does (1–2 sentences). */
  what: string;
  /** Step-by-step instructions for using this page (3–6 short steps). */
  how: readonly string[];
  /** Optional role-specific guidance shown only to the matching role. */
  roles?: Partial<Record<Role, string>>;
  /** Optional matching section in docs/guides/imt-guide-book.md. */
  guide?: PageHelpGuide;
}

const GUIDE_BOOK = '/api/guides/book';

function guide(label: string, anchor: string): PageHelpGuide {
  return { label, href: `${GUIDE_BOOK}#${anchor}` };
}

export const pageHelp = {
  // ---------------------------------------------------------------------------
  // Workspace navigation
  // ---------------------------------------------------------------------------
  today: {
    title: 'Today',
    short: 'Your daily priorities, due calls, replies, tasks, and recent company changes.',
    what: 'Today brings together the companies, replies, calls, and tasks that need your attention right now in the selected project. It updates as you work so you can start your day in one place.',
    how: [
      'Companies waiting for website contacts appear in Find contact on the Companies page. The check list leaves them out.',
      'Start here shows your first suggestion. Use the counts beside it to open your work queues.',
      'Open a company from its name to review details and available actions.',
      'Check the recent website changes list to spot fresh reasons to reach out.',
      'Managers can use Add companies here. Use the project switcher to change projects.',
      'Do it opens a suggestion. Not now hides it for you for 7 days. After that lists other suggestions and due tasks beside This week.',
    ],
    roles: {
      admin: 'Managers see the whole project day, including unassigned companies, waiting hand-offs, and team progress.',
      researcher: 'BDAs see their own assigned companies to check, calls due, replies waiting, and recent changes.',
      sales: 'Sales sees waiting hand-offs to take, booked calls, follow-ups, and open deals.',
    },
    guide: guide('Your daily routine', 'your-daily-routine'),
  },
  projects: {
    title: 'Projects',
    short: 'Switch between research projects, check progress, or create a new project.',
    what: 'Projects keep each business line, its companies, qualification rules, mailboxes, and history strictly separate. Open any project card or row to work inside it.',
    how: [
      'Search by name to find a project.',
      'Click a project to open its Today screen.',
      'Check the company counts and training status before starting outreach.',
    ],
    roles: {
      admin: 'Managers can create new projects, open archived projects in read-only mode, or delete a project after a safety backup.',
      researcher: 'You see only the projects assigned to you. Ask a Manager if you need access to another project.',
      sales: 'You see only the projects assigned to you. Ask a Manager if you need access to another project.',
    },
    guide: guide('Projects, team, and targets', 'projects-team-and-targets'),
  },
  settings: {
    title: 'Settings',
    short: 'Manage your account, notifications, integrations, and workspace controls.',
    what: 'Settings holds your personal account preferences alongside workspace-wide controls for team access, AI providers, brands, mailboxes, targets, and integrations.',
    how: [
      'Choose a group to open its section list or use Find a setting. All settings returns to the group cards. Search for Monday to find your summary email preference.',
      'Managers can open the setup guide from Company profile and find Audit history or Assistant quality in the menu.',
      'Save each section separately. View as is read-only.',
    ],
    roles: {
      admin: 'Managers configure team accounts, AI providers, assistant limits, brands, mailboxes, targets, webhooks, and sign-up domains.',
      researcher: 'BDAs manage their own password, Monday summary email, Calendar sync, Slack alerts, and Chrome connection.',
      sales: 'Sales manages their own password, Monday summary email, Calendar sync, Slack alerts, and Chrome connection.',
    },
    guide: guide('Admin: settings and integrations', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  welcome: {
    title: 'Setup checklist',
    short: 'Step-by-step workspace setup for company details, projects, mailboxes, and team.',
    what: 'The first two setup steps are required. Managers can finish the mailbox, company import and team steps later.',
    how: [
      'Open each numbered card in order and fill in your workspace and brand details.',
      'Create your first project, capture its website, and draft qualification rules.',
      'Add a project mailbox, bring in your first companies, and invite teammates, or skip optional steps for later.',
      'Click Finish setup when the first two steps are complete.',
    ],
    roles: {
      admin: 'Only Managers can open and complete the Setup checklist. You can return to it any time from Settings.',
    },
    guide: guide('Projects, team, and targets', 'projects-team-and-targets'),
  },

  // ---------------------------------------------------------------------------
  // Project navigation
  // ---------------------------------------------------------------------------
  leads: {
    title: 'Companies',
    short: 'Browse companies, filter the list and open a company to see what to do next.',
    what: 'Companies lists the businesses in this project. Everyone can add a company or record an inquiry.',
    how: [
      'Choose a view beside Search and Filters. The table shows the next step for each company. Look below the row for its website, time in stage, qualification, contact, service fit and country. BDAs start with their own companies.',
      'Use Search and Filters to narrow by stage, owner, fit score, Company checked, channel, email availability or days without activity. Select Add group in Filters to combine conditions with any or all.',
      'Below the table, select Find contact to see website-only imports. Needs AI explains why the website search found no usable email or phone. No AI runs automatically.',
      'Open Summary and select Potential partners to see companies ruled out only because they sell similar services.',
      'Managers and BDAs can also upload a list or use Find online.',
      'Select companies, qualify new imports or use Import and qualify in Discovery. Review the AI estimate and monthly budget. If prompted, enter the six-digit code from your account email within 10 minutes. Follow progress or stop checks from Analysis running. The list stays still while you work. Select Show new results to load what is ready.',
    ],
    roles: {
      admin: 'Managers see every company in the project, can assign to any BDA, export CSVs, and archive or merge records.',
      researcher: 'BDAs open on Mine by default, can take unassigned companies, run checks, and qualify companies.',
      sales: 'Sales can browse and filter companies, add a company or inquiry, and open records to track calls and deals.',
    },
    guide: guide('Saved views and filters on Companies', 'saved-views-and-filters-on-companies'),
  },
  'lead-library': {
    title: 'Company library',
    short: 'Find and import companies from the shared company library into a project.',
    what: 'Search the shared company catalog by service, country, contact availability, quality, and priority, review overlap warnings and a 20-company preview, then add matches to a project without using AI.',
    how: [
      'Choose a target project, one service, and one or more countries from the catalog.',
      'Pick contact availability, quality levels, priority, optional city or industry text, and how many companies to find.',
      'Click Find companies to scan the catalog, then review counts, overlap details, the 20-company preview, and the qualification estimate.',
      'Click Add companies to import the matches, then open the filtered Companies list to run checks.',
    ],
    roles: {
      admin: 'Managers can import into any active project with no daily cap and configure the catalog or daily limit in Settings.',
      researcher: 'BDAs can import into assigned active projects up to the remaining daily allowance shown on this page.',
    },
    guide: guide('Finding and enriching companies', 'finding-and-enriching-companies'),
  },
  campaigns: {
    title: 'Campaigns',
    short: 'Track inbound marketing campaigns, hosted forms, members, and won revenue payback.',
    what: 'Campaigns track where inbound companies come from—such as ads, events, or hosted forms—and measure how much won revenue each campaign brings back.',
    how: [
      'Review the table to compare company counts, qualified fits, interested prospects, and campaign spend.',
      'Click any campaign or Payback & members to view first-touch and even-split won revenue alongside member companies.',
      'Managers can open Form or Submissions to check the form or read entries.',
    ],
    roles: {
      admin: 'Only Managers can create or edit campaigns, set spend, start or pause campaigns, view form links, or manage members.',
      researcher: 'BDAs can review campaign performance, payback figures, and member companies in read-only mode.',
      sales: 'Sales can review campaign performance, payback figures, and member companies in read-only mode.',
    },
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'campaigns:detail': {
    title: 'Campaign payback & members',
    short: 'Inspect first-touch and even-split won revenue and manage companies in this campaign.',
    what: 'This view breaks down one campaign’s payback—showing first-touch and even-split won revenue by currency—and lists every active company linked to it.',
    how: [
      'Compare First-touch revenue against Even-split revenue and actual campaign cost.',
      'Review the member companies table to see each company’s stage and membership status.',
      'Click any company name to open its full record, or click Back to campaigns to return to the list.',
    ],
    roles: {
      admin: 'Managers can add or remove companies and change their membership status.',
      researcher: 'BDAs can read payback figures and member lists here.',
      sales: 'Sales can read payback figures and member lists here.',
    },
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  signals: {
    title: 'Signals',
    short: 'Collect public hiring posts and buying signals, then turn strong ones into companies.',
    what: 'Signals captures public job posts and market news that suggest a company may need your services. Review incoming posts, accept relevant ones, and create or link matching companies.',
    how: [
      'Paste a public post or capture one with Chrome. Managers can also set up signal sources.',
      'Filter by status, source, service category or proposal stage. Sort by priority or newest first.',
      'Review each post and accept promising signals or dismiss irrelevant ones.',
      'For Accept and qualify selected, review the AI estimate and enter your emailed code if prompted. Each linked company is checked once.',
    ],
    roles: {
      admin: 'Managers can also set up automated sources when available.',
      researcher: 'BDAs can add posts, review incoming signals, accept strong buying signs, and link them to companies.',
    },
    guide: guide('Finding and enriching companies', 'finding-and-enriching-companies'),
  },
  pipeline: {
    title: 'Pipeline',
    short: 'Visualise companies by stage on Kanban or Table, plus weekly movement and forecast.',
    what: 'Pipeline shows every active company arranged by stage so you can spot stalled deals, check weekly changes, and review expected monthly revenue.',
    how: [
      'Below the board or table, check What moved since Monday and expand Forecast to compare targets against won, expected, and weighted revenue.',
      'Use saved views, owner, inactivity, and sort controls at the top to focus on the right companies.',
      'Switch between Kanban and Table views, or click Open in Companies to work on the filtered list.',
      'Drag a card or use Move to choose an allowed stage. You can add a reason when moving back.',
    ],
    roles: {
      admin: 'Managers see every owner and can move qualified companies across allowed stages or reopen Not a fit companies.',
      researcher: 'BDAs can track their companies across stages and move companies through BDA stages after qualification.',
      sales: 'Sales can move companies at Replied or later to Proposal.',
    },
    guide: guide('Pipeline and Kanban board', 'pipeline-and-kanban-board'),
  },
  'pipeline:kanban': {
    title: 'Pipeline · Kanban',
    short: 'Drag-and-drop stage columns with days in stage, fit scores, and expected values.',
    what: 'The Kanban board groups companies into columns by their current stage, highlighting days in stage, past-due close dates, and stalled records.',
    how: [
      'Scan each stage column to see totals and stalled badges.',
      'Drag a company card to a highlighted allowed column, or open its Move menu.',
      'Click Load more at the bottom of a busy column to see additional companies.',
    ],
    guide: guide('Pipeline and Kanban board', 'pipeline-and-kanban-board'),
  },
  'pipeline:table': {
    title: 'Pipeline · Table',
    short: 'Compact spreadsheet-style view of companies filtered by stage and owner.',
    what: 'Table view lists pipeline companies in rows so you can compare stages, owners, scores, and expected deal values side by side.',
    how: [
      'Click any stage count chip to focus the table on one stage.',
      'Use Columns in View actions to choose which fields appear.',
      'Click a company name to open its full record.',
    ],
    guide: guide('Pipeline and Kanban board', 'pipeline-and-kanban-board'),
  },
  tasks: {
    title: 'My tasks',
    short: 'Track your personal and company follow-up tasks by due date.',
    what: 'My tasks shows your follow-ups for this project. Filter by due date or check what you’ve completed.',
    how: [
      'Click Add a task, give it a clear title, and optionally attach a due date or a company.',
      'Use the filter buttons (Open, Overdue, Today, Upcoming, No date, Completed) to narrow your list.',
      'Tick the checkbox to complete a task, untick it to reopen, or delete tasks you no longer need.',
    ],
    roles: {
      admin: 'Managers can filter by teammate, assign tasks to any active project member, and reassign tasks whose owner was removed.',
      researcher: 'BDAs can manage their own tasks and see teammates’ tasks on company records.',
      sales: 'Sales can manage their own tasks and see teammates’ tasks on company records.',
    },
    guide: guide('My tasks and the Ask IMT button', 'my-tasks-and-the-ask-imt-button'),
  },
  funnels: {
    title: 'Sequences',
    short: 'Build multi-step follow-up sequences, reusable templates, Outbox, and email reports.',
    what: 'Sequences groups your project’s email outreach tools in one place: multi-step follow-up sequences, approved templates and snippets, scheduled Outbox emails, and performance reports.',
    how: [
      'Use the tabs below to switch between Sequences, Templates & snippets, Outbox, and Email reports.',
      'Before starting a sequence, a Manager needs to set up a matching mailbox and a copy address.',
      'Click any sequence row to inspect enrolled companies, pause an individual company, or review counts.',
    ],
    roles: {
      admin: 'Managers create, edit, activate, and pause sequences, approve or retire templates, and oversee everyone’s Outbox.',
      researcher: 'BDAs enroll qualified companies into active sequences, pause or resume single enrollments, draft templates, and track their own Outbox.',
    },
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'funnels:sequences': {
    title: 'Outreach sequences',
    short: 'Create and run multi-step email, call, and task follow-up sequences.',
    what: 'A sequence starts with an email and can have up to four steps. Follow-ups can send an email, create a call or task, or stop the sequence.',
    how: [
      'Filter or search existing sequences by status, type, audience, or performance.',
      'Open a sequence to inspect each step, check enrolled companies, or pause one company without affecting others.',
      'Managers can choose whether replies stop the sequence. Bounces and opt-outs always stop it for that address.',
    ],
    roles: {
      admin: 'Managers can create new sequences, edit drafts, switch open counting, and start or pause sequences.',
      researcher: 'BDAs can enroll qualified companies into active sequences and pause or resume individual companies.',
    },
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'funnels:templates': {
    title: 'Templates & snippets',
    short: 'Create, preview, approve, and reuse email templates and / snippets.',
    what: 'Save email drafts as templates and reuse short pieces of text as snippets. A Manager must approve a template before you can use it for sending.',
    how: [
      'Switch between Templates and Snippets at the top of the library.',
      'Click New template to draft a Whole project or Only me template with merge fields.',
      'Use Preview on a qualified company to check formatting and first-email rules. Replace any unfilled text before approving.',
      'Use Revisions to view earlier approved versions without losing history.',
    ],
    roles: {
      admin: 'Managers can create, edit, approve, and retire project templates, and manage shared snippets.',
      researcher: 'BDAs can create and edit their own Draft templates and personal snippets, and use Manager-approved templates in the composer.',
    },
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'funnels:snippets': {
    title: 'Snippets',
    short: 'Short reusable text blocks inserted in the email composer by typing /.',
    what: 'Snippets are short, reusable blocks of text—like intros, booking lines, or proof points—that you can drop into any email by typing / followed by the shortcut.',
    how: [
      'Click New snippet and choose a short slash shortcut, title, and text.',
      'Choose Whole project to share it with teammates or Only me to keep it private.',
      'Type / in any company email composer to search and insert your saved snippets.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'funnels:outbox': {
    title: 'Outbox',
    short: 'Review, reschedule, cancel, or restore scheduled Send later emails.',
    what: 'Outbox tracks every email scheduled with Send later across Scheduled, Sending / unconfirmed, Blocked, Sent, and Cancelled states. Each email rechecks safety rules right before delivery.',
    how: [
      'Switch status tabs to see queued messages, blocked sends that need attention, or sent confirmations.',
      'Use Edit / Reschedule on scheduled emails to adjust timing or copy (AI-drafted copy must be cancelled to draft before editing).',
      'Cancel a scheduled email to stop it. Only the sender can restore a blocked or cancelled message to drafts.',
    ],
    roles: {
      admin: 'Managers can reschedule or cancel project emails. Approved AI text can only be revised in drafts.',
      researcher: 'BDAs see and manage their own scheduled emails and can restore their own blocked or cancelled messages to drafts.',
    },
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'funnels:reports': {
    title: 'Email reports',
    short: 'Find companies that opened or clicked and compare results across emails.',
    what: 'Email reports shows which emails drew a response and who owns the follow-up. Opens are approximate because mail apps can load images automatically. Clicks exclude suspected scanners.',
    how: [
      'Filter Who opened or clicked by activity in the last 7 or 30 days. Each row shows one email, its total counts and the latest matching activity. Select the company to open its email history.',
      'Opening the same email again at least an hour later creates a reminder for tomorrow unless a call task from a click is open. A click replaces that reminder with a call task for today. Further clicks update the deadline and keep the assigned person.',
      'Check the bell for new tasks. Managers get the alert when there is no owner. Replies, opt-outs and bounces stop new follow-up tasks.',
      'In All emails, “3 of 12” means 3 of the 12 emails sent with counting on.',
      'Compare replies, calls booked and hand-offs by template revision and sequence step.',
      'Check Best send times in the recipient’s estimated local time. Small samples show “too few”.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  inbox: {
    title: 'Inbox',
    short: 'Read and answer incoming replies matched to companies in this project.',
    what: 'Inbox gathers email replies that were matched to companies in this project, sorted by wait time so your team can answer within the working-hour target.',
    how: [
      'Start on the Waiting tab to see unanswered replies ordered by how long they have waited.',
      'Open a reply to read the conversation, choose a category or send an answer.',
      'Mark a reply Interested to open the hand-off form if the company is still with your team.',
    ],
    roles: {
      admin: 'Managers see all matched replies across the project, including unassigned companies, and can undo a mistaken automatic opt-out block.',
      researcher: 'BDAs see matched replies for companies assigned to them.',
    },
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  'inbox:waiting': {
    title: 'Inbox · Waiting',
    short: 'Matched replies waiting for your answer, excluding out-of-office and bounce notices.',
    what: 'Waiting lists incoming replies that have not yet been answered or handled, tracking age in working hours.',
    how: [
      'Open the oldest waiting replies first to stay inside the response target.',
      'Reply directly from the reading pane or mark the reply handled once dealt with.',
      'Hand interested companies to Sales when they ask for a call or proposal.',
    ],
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  'inbox:interested': {
    title: 'Inbox · Interested',
    short: 'Replies marked as interested prospects ready for next steps or Sales hand-off.',
    what: 'Interested filters the project inbox to prospects who showed positive interest so you can follow up quickly or hand them over to Sales.',
    how: [
      'Review each interested thread and confirm key details before replying.',
      'Choose Interested to start a Sales hand-off and add a note.',
      'Open the company page if you need full context or contacts.',
    ],
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  'inbox:all': {
    title: 'Inbox · All',
    short: 'All matched replies you can see, including answered and handled ones.',
    what: 'All shows the complete history of matched replies for companies you can see in this project.',
    how: [
      'Browse earlier conversations to check what was already agreed.',
      'Use pagination controls at the bottom to review older replies.',
      'Click the company link in the reading pane to jump to its record.',
    ],
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  calls: {
    title: 'Calls',
    short: 'Work through due callbacks, booked calls, and sequence call tasks.',
    what: 'Calls lists companies assigned for calling. Check due callbacks and booked calls here. Logging a call leaves the qualification unchanged.',
    how: [
      'Choose Me, Everyone or a teammate in Assigned to. Select a status count to filter the list.',
      'Call now shows the first due company in this view. Start the call opens the outcome form. Dial separately.',
      'Log the outcome after each call, download a calendar invite, or open Prepare for this call for a quick brief.',
    ],
    roles: {
      admin: 'Managers can view any teammate’s call queue and add results to the call history.',
      researcher: 'BDAs work through qualified outreach calls and callbacks, and can hand interested prospects to Sales.',
      sales: 'Sales works through booked calls, downloads calendar invites, and opens call briefs before joining.',
    },
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  sales: {
    title: 'Sales leads',
    short: 'Take Sales hand-offs, schedule calls, log results, and manage offers to close.',
    what: 'Sales leads tracks every company handed over to Sales across six clear steps: waiting to be taken, scheduling a call, booked calls, open offers, reconnect later, and closed outcomes.',
    how: [
      'Start on New. Sales can take an unclaimed company and Managers can assign an owner.',
      'Check Call to schedule, Call booked, Offer waiting, Later and Won or lost for next steps.',
      'Book calls within working hours, open Prepare for this call before dialling, and record outcomes or signed terms.',
      'Use the saved views and sorting options. Managers can also filter by teammate.',
    ],
    roles: {
      admin: 'Managers can view every Sales person’s queue and assign or reassign Sales ownership.',
      sales: 'Sales takes unassigned hand-offs first come, first served, manages their own calls and offers, and records Won, Lost, or Later.',
    },
    guide: guide('Taking hand-offs and booking calls', 'taking-hand-offs-and-booking-calls'),
  },
  'sales:new': {
    title: 'Sales leads · New',
    short: 'Handed-over companies waiting for a Sales owner to claim them.',
    what: 'New lists companies handed over by BDAs or Managers that do not yet have a Sales owner.',
    how: [
      'Read the hand-off note to understand why the company is interested.',
      'Sales can claim an unassigned company with Take. The first person to take it becomes its Sales owner.',
      'Open the company record if you want to check DNA or prior replies first.',
    ],
    guide: guide('Taking hand-offs and booking calls', 'taking-hand-offs-and-booking-calls'),
  },
  'sales:schedule': {
    title: 'Sales leads · Call to schedule',
    short: 'Claimed hand-offs that need a discovery or intro call booked.',
    what: 'Schedule call lists handed-over companies that have an owner and are waiting for a call time to be booked.',
    how: [
      'Confirm the prospect’s time zone and contact details.',
      'Click Schedule call and choose a slot inside workspace working hours.',
      'Use Later if the prospect asked to speak on a future date instead.',
    ],
    guide: guide('Taking hand-offs and booking calls', 'taking-hand-offs-and-booking-calls'),
  },
  'sales:call': {
    title: 'Sales leads · Call booked',
    short: 'Upcoming scheduled calls ready for preparation, calendar invite, and call results.',
    what: 'Call booked shows companies with an active scheduled call, along with calendar invites and call preparation tools.',
    how: [
      'Click Prepare for this call for a cited summary, questions to ask, and possible objections.',
      'Click Add to calendar to download an invite, or Move call if the time changes.',
      'After the call, click Call result to record what happened and set the next step.',
    ],
    guide: guide('Preparing and practising for calls', 'preparing-and-practising-for-calls'),
  },
  'sales:offer': {
    title: 'Sales leads · Offer waiting',
    short: 'Companies at Proposal with a Sales owner.',
    what: 'Offer waiting shows companies at Proposal so you can follow up on an offer.',
    how: [
      'Review expected monthly value, close date, and next step.',
      'Open the company to manage multiple deals or adjust forecast confidence.',
      'Record Won or Lost with a clear reason once the customer decides.',
    ],
    guide: guide('Managing deals, proposals, and forecast', 'managing-deals-proposals-and-forecast'),
  },
  'sales:later': {
    title: 'Sales leads · Later',
    short: 'Companies set aside until a chosen return date.',
    what: 'Companies return to their owner on the chosen date. If the owner has left, they return to New.',
    how: [
      'Check each company’s return date and reason.',
      'Leave future-dated companies until they come due, or open one to review notes.',
      'Schedule a call once the return date arrives.',
    ],
    guide: guide('Managing deals, proposals, and forecast', 'managing-deals-proposals-and-forecast'),
  },
  'sales:closed': {
    title: 'Sales leads · Won or lost',
    short: 'Won and Lost hand-offs kept for revenue reporting and history.',
    what: 'Closed lists companies whose deals finished as Won or Lost, preserving signed terms, loss reasons, and competitors.',
    how: [
      'Review closed outcomes to check signed monthly values and common loss reasons.',
      'Open a company to review its deals and history.',
      'Use the revenue figures in Pipeline to review wins.',
    ],
    guide: guide('Managing deals, proposals, and forecast', 'managing-deals-proposals-and-forecast'),
  },
  training: {
    title: 'Training',
    short: 'Manage source documents, edit qualification rules, review suggestions, and publish versions.',
    what: 'Training defines what makes a company a good fit for this project. Add reference documents or websites, draft and refine criteria and exclusions, then publish a version so checks can run.',
    how: [
      'Upload documents, capture your website, or add notes to the training library.',
      'Click Train AI to draft updated rules from your sources, or edit criteria, exclusions, and service categories directly. Managers can mark criteria required before publishing.',
      'Save your draft and resolve any open questions.',
      'Publish when ready. Managers can choose a group to requalify and review the AI estimate and remaining budget. Enter your emailed code if prompted.',
    ],
    roles: {
      admin: 'Managers can also use Training coach, approve rule suggestions in batches, view impact estimates, and start project-wide requalification.',
      researcher: 'BDAs can add sources, edit draft rules, and publish updated training versions.',
    },
    guide: guide('Training, rule suggestions, Training coach, and Approved answers', 'training-rule-suggestions-training-coach-and-approved-answers'),
  },

  // ---------------------------------------------------------------------------
  // More navigation
  // ---------------------------------------------------------------------------
  overview: {
    title: 'Overview',
    short: 'Project summary, key counts, daily outreach progress, and conversion metrics.',
    what: 'Overview gives a high-level snapshot of this project—company counts, training readiness, recent activity, conversion rates, and quick queues that need attention.',
    how: [
      'Check the top summary cards and training badge to confirm the project is ready.',
      'Review conversion trends, AI usage, and any unassigned or waiting company queues.',
      'Managers can edit project details and set the word limit, links and formatting under First email rules in Project settings.',
    ],
    roles: {
      admin: 'Managers see team email progress, unassigned companies, recent Not a fit reviews, and project archive or delete controls.',
      researcher: 'BDAs see companies waiting for their check, daily email progress, and conversion summary.',
      sales: 'Sales sees overall project counts and quick links to open companies.',
    },
    guide: guide('Projects, team, and targets', 'projects-team-and-targets'),
  },
  review: {
    title: 'Review queue',
    short: 'Review assigned companies and checks that may need attention.',
    what: 'This queue includes assigned companies, unreviewed results and outdated checks. Companies marked Not a fit and those still in Find contact are left out.',
    how: [
      'Open each company from the queue to inspect its findings and evidence.',
      'Verify the website evidence and confirm whether it meets your published rules.',
      'Record your decision or leave a research note if the company needs more review.',
    ],
    roles: {
      admin: 'Managers can review any company in the project and reopen Not a fit records when needed.',
      researcher: 'BDAs review assigned companies and unlock contact details by marking good fits Qualified.',
    },
    guide: guide('Checking Company DNA and qualifying', 'checking-company-dna-and-qualifying'),
  },
  mailbox: {
    title: 'Mailbox',
    short: 'Configure project brand mailboxes, check DNS health, and browse mail folders.',
    what: 'Mailbox lets Managers connect and monitor each brand’s sending and incoming email account for this project, and browse Inbox, Outbox, Sent, and Draft folders.',
    how: [
      'Click Add mailbox to connect a sending address tagged with one brand and an optional owner.',
      'Review DNS health, bounce alerts, and daily sending caps on each mailbox card.',
      'After a bounce cooldown, the daily limit rises in steps. Choose Resume now to end the pause early or Keep paused to cancel the automatic restart.',
      'If bounces pause the mailbox again during the repeat window, check the list and mailbox before pressing Resume. Bounced addresses stay blocked across projects.',
      'Click Sync inbox to fetch fresh incoming replies immediately, or switch folders below to inspect messages.',
      'Use Project defaults to set a shared booking link and outreach proof for this project.',
    ],
    roles: {
      admin: 'Only Managers can open Mailbox, add or edit credentials, change daily caps, pause or resume mailboxes, and browse all folders.',
    },
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'mailbox:inbox': {
    title: 'Mailbox · Inbox',
    short: 'Incoming messages received by this project’s connected mailboxes.',
    what: 'Mailbox Inbox shows incoming messages fetched from this project’s synced mailboxes, including replies that still need linking to a company.',
    how: [
      'Select a message on the left to read its plain-text content safely.',
      'Link unmatched messages to the right company in this project if needed.',
      'Open the linked company’s Outreach tab to reply.',
    ],
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  'mailbox:outbox': {
    title: 'Mailbox · Outbox',
    short: 'Unsent email attempts and queued sequence steps.',
    what: 'Check why an email was refused or see when a sequence step is due. For Send later emails, open Outbox under Sequences.',
    how: [
      'Filter by mailbox or search by recipient to find a specific queued email.',
      'Open a row to check its status and linked company.',
      'Open the company’s Outreach tab to pause a queued sequence.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'mailbox:sent': {
    title: 'Mailbox · Sent',
    short: 'Outreach emails marked as sent for this project.',
    what: 'Sent shows messages marked as sent. Check Mailbox Outbox for refused attempts.',
    how: [
      'Search by company, recipient, or subject to find a sent email.',
      'Select a row to read the exact message that went out.',
      'Use the company link to inspect replies or sequence status.',
      'Emails from an earlier sending address are hidden. Choose Show them to see them.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'mailbox:drafts': {
    title: 'Mailbox · My drafts',
    short: 'Your saved unsent email drafts across companies in this project.',
    what: 'My drafts lists your unsent email drafts for companies in this project so you can pick up where you left off.',
    how: [
      'Select a draft to check its recipient and subject.',
      'Click the company link to continue editing, approving, or sending in the composer.',
      'Use the search box to find a draft by company name or subject.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  activity: {
    title: 'Research log',
    short: 'Inspect website research trails, searches run, and full project activity history.',
    what: 'Review recorded website lookups and project activity to see which pages were checked and what changed.',
    how: [
      'Switch between Research log (website checks and lookups) and Project activity (all project events).',
      'Filter entries by kind or click a company name to focus on one company’s trail.',
      'Click Load more at the bottom to inspect older entries.',
    ],
    guide: guide('Checking Company DNA and qualifying', 'checking-company-dna-and-qualifying'),
  },
  'activity:log': {
    title: 'Research log · Lookups',
    short: 'Chronological record of website searches, pages read, and researched facts.',
    what: 'Review recorded searches and pages read during company research.',
    how: [
      'Use the filter buttons at the top to narrow by research type.',
      'Click any company name to filter the log to that single company.',
      'Review pages read and notes to understand why a value was kept or skipped.',
    ],
    guide: guide('Checking Company DNA and qualifying', 'checking-company-dna-and-qualifying'),
  },
  'activity:project': {
    title: 'Research log · Project activity',
    short: 'Full chronological record of training, company, outreach, and mailbox events.',
    what: 'Project activity lists every recorded project event—training updates, company additions, emails, calls, and settings changes—with who did it and when.',
    how: [
      'Scan the newest events at the top to see what teammates completed recently.',
      'Hover over any relative timestamp to see the exact date and time.',
      'Use this history alongside the Research log when reviewing changes.',
    ],
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  inquiries: {
    title: 'Inquiries',
    short: 'Respond quickly to inbound companies that contacted you via forms or manual intake.',
    what: 'Inquiries gathers companies that came to you through website forms, hosted campaign forms, or manual intake, highlighting any inquiry waiting over 4 working hours.',
    how: [
      'Check Overdue first, then New, Waiting for a check, and Contacted us again.',
      'Click a company name to open its record, check its fit, and reply quickly.',
      'Watch for the Contacted us again badge when an existing company reaches out a second time.',
    ],
    roles: {
      admin: 'Managers receive a bell alert when an inquiry waits over 4 working hours and can click Check overdue now at any time.',
      researcher: 'BDAs should check incoming inquiries promptly so inbound prospects are qualified and answered fast.',
    },
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'inquiries:new': {
    title: 'Inquiries · New',
    short: 'Fresh inbound companies that have just arrived and need an owner.',
    what: 'New lists recently submitted inquiries that have not been assigned or checked yet.',
    how: [
      'Open each company to read the submitted message and source.',
      'Take an unassigned company yourself or ask a Manager to assign it.',
      'Review the qualification result and decide whether to qualify the company. Check the company before sending.',
    ],
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'inquiries:waiting_for_check': {
    title: 'Inquiries · Waiting for a check',
    short: 'Assigned inquiries still waiting for a first action.',
    what: 'These companies have an owner and have waited less than four working hours without action.',
    how: [
      'Open the company, review its details and run AI qualification.',
      'Mark it Qualified or Not a fit so contact details unlock when appropriate.',
      'Check the company and confirm the recipient before sending.',
    ],
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'inquiries:overdue': {
    title: 'Inquiries · Overdue',
    short: 'Inbound companies waiting more than 4 working hours without action.',
    what: 'Overdue highlights inbound companies that have waited longer than 4 working hours so the team can act immediately.',
    how: [
      'Open the longest-waiting company first.',
      'Review the qualification result. If the company qualifies, check it before sending.',
      'Managers can use Check overdue now. Each company triggers at most one overdue alert.',
    ],
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'inquiries:contacted_again': {
    title: 'Inquiries · Contacted us again',
    short: 'Existing companies that submitted another inquiry or form.',
    what: 'Contacted us again flags companies already in this project that submitted a new form or inquiry.',
    how: [
      'Open the company to read their latest message without losing earlier history.',
      'Check the current stage and owner before responding.',
      'Coordinate with Sales if the company is already handed over.',
    ],
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  duplicates: {
    title: 'Duplicates',
    short: 'Review possible duplicate company pairs and safely merge true matches.',
    what: 'Duplicates spots pairs of active companies in this project that share a website, similar name, business email domain, or phone number so your list stays clean without losing history.',
    how: [
      'Review each suggested pair and see why IMT flagged it.',
      'Click Different companies if they are unrelated, or Decide later to revisit them.',
      'Managers can click Same company — merge to preview field choices and combine both records in one safe step.',
    ],
    roles: {
      admin: 'Only Managers can preview and confirm merges. Merging keeps contacts, history, deals, suppressions, and fixed brands intact.',
      researcher: 'BDAs can review pairs and mark Different companies or Decide later, and ask a Manager to merge confirmed duplicates.',
    },
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'daily-list': {
    title: 'Daily list',
    short: 'The companies the daily share handed out today, yesterday or on an earlier day.',
    what: 'Daily list shows every company the daily share gave out on one day, who it went to, and whether work on it has started. It only reads what is already saved and never changes a company.',
    how: [
      'Choose Today, Yesterday or an earlier day at the top. Only days with hand-outs appear.',
      'Select Not started, In progress or Needs repair to show only those companies. Select it again to show all.',
      'Not started means nobody has done anything on the company since its hand-out day. Any comment, draft, email, call, task, check, stage move or new contact makes it In progress.',
      'Needs repair means the latest company check failed, was unclear or no longer stands, or the website has moved. Open the company to fix it first.',
      'Open a company from its name to work on it.',
    ],
    roles: {
      admin: 'Managers see everyone’s hand-outs and can choose one person in Handed to.',
      researcher: 'BDAs see only the companies the daily share handed to them.',
      sales: 'Sales sees only companies the daily share handed to them. The daily share normally gives companies to BDAs.',
    },
    guide: guide('Your daily routine', 'your-daily-routine'),
  },
  'assign-rules': {
    title: 'Assignment rules',
    short: 'Route incoming companies or share checked companies daily.',
    what: 'The first matching rule handles incoming companies. Daily share separately splits checked companies that still have no owner, starting at 08:00 workspace time.',
    how: [
      'For Daily share, choose BDAs, set a total for the whole group and give each BDA a percentage, or split evenly. Add a country or filter groups if you want only some companies. Enable it and save.',
      'Check today’s counts and the next run. Confirm Give out today’s share now to use the same daily limit early.',
      'Click New rule to set matching conditions, add filter groups that match any or all of their conditions, and choose a specific owner, an even-share BDA group, or Leave unassigned.',
      'Reorder rules so more specific rules run above broader ones—the first matching rule wins.',
      'Use the Test form to verify which rule matches a sample company.',
      'Preview and confirm assignments for unassigned companies at New or Assigned.',
    ],
    roles: {
      admin: 'Only Managers can view, test, edit, or apply assignment rules. Rules never overwrite an existing owner or assign to Sales.',
    },
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'website-forms': {
    title: 'Website forms',
    short: 'Create signed HTML forms for your own website that feed straight into Inquiries.',
    what: 'Add a form to your website to collect inquiries. Submissions can include consent wording and campaign tracking details.',
    how: [
      'Click New website form, link it to a live campaign, and optionally restrict allowed website origins and daily limits.',
      'Open the form’s HTML snippet and paste it onto your website page.',
      'Copy the HTML or link from the snippet. Rotating the link stops the old one from working.',
    ],
    roles: {
      admin: 'Only Managers can create website forms, view signed snippets, or rotate form links.',
    },
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'check-outcomes': {
    title: 'Do our checks find good customers?',
    short: 'Measure how qualification scores, rules, services, and sources turn into replies and wins.',
    what: 'Managers can compare checks with qualification decisions, replies, booked calls, wins and monthly revenue won by currency.',
    how: [
      'Compare companies checked at least 30 days ago. More recent checks appear under Too new.',
      'Switch breakdown tabs below to compare Score band, Training version, Service, Source, and Month.',
      'Treat results for fewer than ten companies as too early to judge.',
    ],
    roles: {
      admin: 'Only Managers can view this report. It shows aggregate numbers only with no personal contact details.',
    },
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'check-outcomes:score_band': {
    title: 'Check outcomes · Score band',
    short: 'Compare conversion rates across 0–49, 50–59, 60–79, and 80–100 fit-score bands.',
    what: 'Score band groups mature checked companies by their fit score to verify whether higher scores convert better.',
    how: [
      'Compare positive replies, booked calls and wins. Revenue shows monthly value won in each currency.',
      'Use this to decide if your qualifying threshold in Settings needs adjusting.',
      'Check sample counts before changing rules.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'check-outcomes:training_version': {
    title: 'Check outcomes · Training version',
    short: 'Compare how each published training version performed on replies and wins.',
    what: 'Training version compares outcomes across published rule versions so you can verify whether updates improved targeting.',
    how: [
      'Compare mature conversion rates between older and newer published versions.',
      'Look at Too new counts to see how many recent checks are still maturing.',
      'Keep versions that produce stronger positive replies and won revenue.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'check-outcomes:service': {
    title: 'Check outcomes · Service',
    short: 'Compare outcomes across matched service categories.',
    what: 'Service breaks down checked companies by matched service category so you can see which services convert best.',
    how: [
      'Compare reply, call, and win rates for each service line.',
      'Spot services that attract interest but stall before closing.',
      'Use these insights to refine service descriptions in Training.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'check-outcomes:source': {
    title: 'Check outcomes · Source',
    short: 'Compare outcomes by how companies entered this project.',
    what: 'Source compares manual entries, database imports, forms, signals, and discovery to show which channels bring the strongest customers.',
    how: [
      'Compare qualification and win rates across acquisition sources.',
      'Focus team time on sources that produce high positive reply and win rates.',
      'Review low-performing sources for better list filtering.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'check-outcomes:month': {
    title: 'Check outcomes · Month',
    short: 'Track check volume, reply rates, and won revenue month by month.',
    what: 'Month tracks checked companies over time so you can spot seasonal trends and steady improvements.',
    how: [
      'Compare recent mature months against earlier baselines.',
      'Check revenue won per currency alongside checked volume.',
      'Note that the newest month mostly appears under Too new until 30 days pass.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  answers: {
    title: 'Approved answers',
    short: 'Maintain approved brand Q&A entries that the Assistant can quote with citations.',
    what: 'Approved answers is this project’s vetted Q&A library for common prospect questions. Only Approved entries on active brands are quoted by Ask IMT, always with an exact citation.',
    how: [
      'Search by question, brand, or tag, or filter by Draft, Approved, or Retired status.',
      'Expand a question to read the answer. Check its brand and status before using it.',
      'Ask IMT can look up matching approved answers when you are preparing a reply or call.',
    ],
    roles: {
      admin: 'Only Managers can create, edit, approve, or retire entries in Approved answers.',
      researcher: 'BDAs can browse and copy approved answers or ask the Assistant to find one.',
      sales: 'Sales can browse and copy approved answers or ask the Assistant to find one during call prep.',
    },
    guide: guide('Training, rule suggestions, Training coach, and Approved answers', 'training-rule-suggestions-training-coach-and-approved-answers'),
  },

  // ---------------------------------------------------------------------------
  // Company record & tabs
  // ---------------------------------------------------------------------------
  company: {
    title: 'Company record',
    short: 'Full workspace for one company: stage path, DNA, outreach, qualification, and activity.',
    what: 'A company record brings together its current stage, key fields, Company DNA, contacts, outreach, qualification evidence, deals, and full history in one place.',
    how: [
      'Use See why for the fit score. Use Hide or Show guidance to close or reopen the next step. The stage path shows the next step and a checklist for qualification, owner, brand and first email. If a new check pauses outreach, a Manager or the owning BDA can keep the company qualified or move it to the suggested stage.',
      'Use the four tabs—Profile, Outreach, Qualification, and Activity—to move between research, messaging, evidence, and history.',
      'You can mark a company Qualified or keep it qualified without a company check. Check the company before sending.',
      'Potential partner means the check found a competitor and no other exclusion. Qualifying the company removes the badge.',
      'Next in Profile picks the action that matters most for this company now (after a hand-off, the Sales steps). Do it opens the card or tab; nothing changes until you confirm.',
    ],
    roles: {
      admin: 'Managers can edit details, assign owners, qualify, choose brands, send outreach, manage deals, and archive or reopen the company.',
      researcher: 'BDAs check DNA, qualify companies, send outreach, log calls, and hand interested companies to Sales.',
      sales: 'Sales can take hand-offs, book calls and update deals. After hand-off at Replied or later, they can send the exact prepared video reply.',
    },
    guide: guide('Company page', 'company-page'),
  },
  'company:profile': {
    title: 'Profile',
    short: 'Company DNA facts, contacts, check status, brand, deals, and where the company came from.',
    what: 'Profile brings together company research, contacts, brand, deals and where the company came from. DNA answers can draw on company notes and team comments.',
    how: [
      'Review contacts and buying roles. Managers and BDAs always see email addresses and phone numbers. Sales sees them after qualification.',
      'Website contacts show the page where each detail was found. If the search failed, Contact search explains why.',
      'Before sending, open the check date or reason to see the evidence. Managers and BDAs can quote the company website, confirm the country and addresses, and review the latest DNA. Check again after 30 days or when details change.',
      'A Manager or the owning BDA can choose the brand from Companies, the checklist or Profile even before the check. The first email attempt fixes it.',
    ],
    guide: guide('Company page', 'company-page'),
  },
  'company:outreach': {
    title: 'Outreach',
    short: 'Write emails, review replies, manage sequences, log calls, and prepare WhatsApp or video.',
    what: 'Review replies and log calls here. Managers and BDAs can also write emails, schedule sends and manage sequences.',
    how: [
      'Choose a section to jump to replies, calls or other tools available to your role.',
      'Choose a matching brand mailbox and follow the project’s first email checklist. By default, use plain text under 80 words with no links or images, aim for a subject of 70 characters or fewer, remove attachments from first emails, and fill in every placeholder.',
      'In Inbox preview, compare mail apps, desktop and mobile widths, and light and dark modes. Use Send a test for a separate copy in up to four of your own inboxes. Tests do not contact the company or count toward sending goals.',
      'Track replies, sequence pauses, and logged calls in one place so every touch stays coordinated.',
    ],
    roles: {
      admin: 'Managers can compose and schedule emails, manage sequence enrollments, log calls, and hand companies to Sales.',
      researcher: 'BDAs can write and schedule emails, manage individual follow-ups and hand their own companies to Sales.',
      sales: 'Sales can review replies, log calls and prepare WhatsApp links. Email is limited to the prepared video reply after hand-off at Replied or later.',
    },
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'company:outreach:email': {
    title: 'Outreach · Email & replies',
    short: 'Compose emails, schedule Send later, check replies, video replies, and WhatsApp.',
    what: 'Jump to the email composer, incoming replies, video reply tools, WhatsApp links, and sent email history.',
    how: [
      'Choose a template before Draft with AI to keep its purpose and use screened DNA and current check evidence.',
      'Use Inbox preview to compare Gmail, Outlook web and desktop, Yahoo and Apple Mail. Switch width or theme and check the warnings below the preview.',
      'Choose Send a test to check the displayed version in up to four of your own inboxes. The project mailbox sends each copy separately. IMT remembers your entries and logs test deliveries for Managers. Tests leave the company stage and outreach totals unchanged.',
      'Check Must fix and Good to know before sending. Fields with internal notes use Fix and humanize, or Fill the fields without AI if you skip the rewrite.',
      'Review replies. A Manager or the BDA who owns the company can hand it to Sales.',
      'Review sent email history and delivery status below.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'company:outreach:sequences': {
    title: 'Outreach · Sequences',
    short: 'Enroll this company in an active follow-up sequence or pause its enrollment.',
    what: 'Jump to this company’s sequence enrollments to add it to a sequence, check the next send date, or pause just this company.',
    how: [
      'Click Add to sequence on a qualified company to enroll a contact.',
      'Check sent step counts and the next scheduled follow-up.',
      'Pause or resume follow-ups for just this company. Sending checks still apply.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'company:outreach:calls': {
    title: 'Outreach · Calls',
    short: 'Log call outcomes, review past call notes, and hand interested companies to Sales.',
    what: 'Add a call result or read earlier conversations. Each new entry keeps the previous ones intact.',
    how: [
      'Pick the call outcome and add brief notes after speaking with the company.',
      'Set a callback date when someone asks you to call back.',
      'A Manager or the BDA who owns the company can hand it to Sales with a note.',
    ],
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  'company:qualification': {
    title: 'Qualification',
    short: 'Rule-by-rule check reasoning, quoted website evidence, past runs, and feedback.',
    what: 'Qualification shows how this company scored against the project’s published rules, with verbatim website quotes, past checks, and human decisions.',
    how: [
      'Expand Reasoning to inspect each criterion. A score of at least 70 and all required criteria are needed for a Qualified recommendation.',
      'Expand Evidence to check cited sources. If the provider is busy, bulk checks pause until the displayed time.',
      'Expand History to compare earlier qualification checks and human decisions.',
    ],
    roles: {
      admin: 'Managers can run fresh checks, decide Qualified or Not a fit, and record Training feedback for the next published version.',
      researcher: 'BDAs can run fresh checks, decide Qualified or Not a fit, and record Training feedback for the next published version.',
      sales: 'Sales can read the full qualification findings, quotes, and check history to prepare for calls.',
    },
    guide: guide('Checking Company DNA and qualifying', 'checking-company-dna-and-qualifying'),
  },
  'company:activity': {
    title: 'Activity',
    short: 'Team comments, stage changes, and the complete chronological timeline for this company.',
    what: 'Activity combines team comments, stage history, research trails, emails, calls, and reviews in one chronological timeline.',
    how: [
      'Add a comment for teammates. Company DNA can use it as a source.',
      'Scroll the timeline to see every email, call, stage move, and research update in order.',
      'Use the links on activity entries to open related details.',
    ],
    guide: guide('Company page', 'company-page'),
  },

  // ---------------------------------------------------------------------------
  // Assistant panel & Chrome capture
  // ---------------------------------------------------------------------------
  assistant: {
    title: 'Assistant',
    short: 'Review suggestions for this page, your daily brief and project questions.',
    what: 'Start my day shows your priorities without using AI. When chat is enabled, Ask IMT can answer questions and suggest actions for your role.',
    how: [
      'Suggested here shows up to five priorities from project records, without using AI. On a company, the heading names the company.',
      'Open shows the matching work. Ask sends the displayed question only when you select it. These questions are marked Uses AI.',
      'Read Start my day for top priorities and due tasks without spending AI tokens.',
      'Type a question or select a suggested prompt. Ask “What can I do?” for a list of buttons for this page; opening it uses no AI. A speech bubble asks at once, and a pencil puts a sentence in the message box to finish.',
      'Pick an answer or type your own. Review each proposal, then Confirm or Decline. If it expires, select Prepare updated proposal.',
      'Rate answers with thumbs up or down to help Managers track assistant quality.',
    ],
    roles: {
      admin: 'Managers can propose team assignments and use Training coach from Training.',
      researcher: 'BDAs can draft emails, sort replies, prepare for calls and research companies.',
      sales: 'Sales can prepare for calls, practise conversations and look up Approved answers. Email help is limited to an existing prepared video reply.',
    },
    guide: guide('The assistant', '6-the-assistant'),
  },
  'extension-capture': {
    title: 'Review captured post',
    short: 'Review a public web page captured from the Chrome extension before saving to a project.',
    what: 'Review captured post lets you inspect the page captured by the IMT Chrome extension, pick the right project and save type, and check for duplicates before saving.',
    how: [
      'Choose the destination project from the Project selector.',
      'Sales can save a company. Managers and BDAs can also save a signal, DNA source or contact.',
      'Check any duplicate or cross-project notice, refine the fields, and click Save.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },
  'extension-capture:signal': {
    title: 'Capture as Signal',
    short: 'Save the captured public job post or news item into the project’s Signals list.',
    what: 'Saves the captured post into Signals so your team can review it as a buying signal.',
    how: [
      'Verify the post title and visible excerpt look accurate.',
      'Confirm the target project.',
      'Click Save post to add it to Signals.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },
  'extension-capture:dna': {
    title: 'Capture as Company DNA',
    short: 'Attach a public company profile page as a stored Company DNA source.',
    what: 'Saves a public company page (never a personal profile) as a DNA source on an existing company.',
    how: [
      'Search for and select the matching company in your project.',
      'Check the captured page title and text.',
      'Click Save to company DNA so future answers can quote the page.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },
  'extension-capture:lead': {
    title: 'Capture as Company',
    short: 'Add a newly discovered business from the browser straight into your project.',
    what: 'Save a company in the selected project. Managers and BDAs can also start a check.',
    how: [
      'Confirm the company name and website address.',
      'Review any duplicate or cross-project warning before saving.',
      'Save the company, or choose Save & qualify to request a check. A person decides whether it qualifies.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },
  'extension-capture:contact': {
    title: 'Capture as Contact',
    short: 'Save a business contact’s public details onto a company in your project.',
    what: 'Save public contact details on a matching company or create the company with the contact.',
    how: [
      'Confirm the company and the contact’s name and role.',
      'Check any email or phone extracted from the page.',
      'Check whether saving will attach the contact to an existing company or create a new one.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },

  // ---------------------------------------------------------------------------
  // Settings sections
  // ---------------------------------------------------------------------------
  'settings:account': {
    title: 'Account & targets',
    short: 'Toggle your Monday summary email, change your password, and view project revenue targets.',
    what: 'Manage your Monday 08:00 summary email, inspect monthly project revenue targets, and update your own account password.',
    how: [
      'Tick or untick Monday summary email to control your weekly summary.',
      'Expand Project · Targets to review or (as Manager) save monthly revenue targets per currency.',
      'Use Your account near the bottom of Settings to change your password and sign out other sessions.',
    ],
    guide: guide('Projects, team, and targets', 'projects-team-and-targets'),
  },
  'settings:team': {
    title: 'Research team',
    short: 'Invite teammates, assign projects, switch roles, send reset links, or remove accounts.',
    what: 'Research team controls who can sign in to IMT, what role they hold, and which projects BDAs and Sales people can reach.',
    how: [
      'Click Invite member to create an account and email an invite link (or use Copy link).',
      'Click Projects next to any BDA or Sales person to update their assigned projects.',
      'Change roles, revoke access, or remove departing accounts while preserving past history.',
      'Open Removed people and click Restore to bring someone back. Assign their projects again and resend the invite if needed.',
    ],
    roles: {
      admin: 'The last active Manager cannot be demoted, revoked, or removed.',
    },
    guide: guide('Projects, team, and targets', 'projects-team-and-targets'),
  },
  'settings:workspace': {
    title: 'Workspace identity & projects',
    short: 'Set workspace branding, create projects, restore archived projects, and estimate costs.',
    what: 'Workspace identity sets the product name, logo, and email footer shown across IMT, alongside tools to create or restore archived projects.',
    how: [
      'Update the workspace name, logo, or email footer note and save.',
      'Click Create research project to launch a new project space.',
      'Open archived projects read-only or click Restore to make them active again.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:appearance': {
    title: 'Appearance',
    short: 'Set the company colours for everyone, and your own brightness and spacing.',
    what: 'Your view controls how the workspace looks in this browser. The company theme sets the colours for everyone.',
    how: [
      'Choose Light or Dark, or use Match my computer to follow your device settings.',
      'Choose Compact to fit more rows on screen or Comfortable for more space.',
      'Your choices take effect immediately. Change them here at any time.',
    ],
    roles: {
      admin: 'Select a company theme to save it for everyone. Change the app name and logo in Workspace.',
    },
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:guide-book': {
    title: 'Team guide book',
    short: 'Choose whether everyone signed in can open the guide book.',
    what: 'The guide book includes instructions for each role and release notes. Test guides and sample files are available only on the sandbox.',
    how: [
      'Turn the switch on to give the whole team access. The change saves immediately.',
      'Open Guide book from the account menu or follow a link in page help.',
      'Turn the switch off to block access, including saved links. The sandbox always keeps all guides available.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:mailboxes': {
    title: 'Workspace mailboxes',
    short: 'Overview of every project’s configured brand mailboxes, caps, and health.',
    what: 'Lists all mailboxes configured across your projects so Managers can monitor daily sending caps, bounce health, and DNS checks in one place.',
    how: [
      'Check each mailbox’s brand tag, DNS indicators, and active or paused status.',
      'Adjust daily caps or pause and resume mailboxes when needed.',
      'In Sending rules, set how long a mailbox rests after bounces and the daily percentages for its restart. The lower of the restart and warm-up limits applies.',
      'During cooldown, choose Resume now or Keep paused. Another bounce pause within the repeat window after automatic restart requires a Manager to resume sending.',
      'Add a mailbox or edit its connection settings here.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'project:ai': {
    title: 'Project AI settings',
    short: 'Choose this project’s AI source, saved keys, and Assistant access.',
    what: 'Each project uses either the workspace AI key, its own API key, or an owner-approved AI route. Client projects use only their own API and search keys.',
    how: [
      'Copy the Project AI ID when the owner needs to list this project in server settings.',
      'Choose an allowed AI source, pick a provider and model, and paste the API key when using this project’s own key.',
      'Save your changes, then run Test connection to check the saved project key.',
      'For client projects, add search keys for web and local discovery and turn on Assistant chat once the model passes the Assistant test.',
      'Tick the team members who can use the Assistant. Access changes save immediately.',
    ],
    roles: {
      admin: 'Only Managers can view key previews, save keys, or test this project’s AI connection.',
    },
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:ai': {
    title: 'AI provider, models by task & costs',
    short: 'Connect your AI provider, choose models by task, and review estimated AI costs.',
    what: 'Choose the main AI model for your workspace. You can use a different model for each type of work. Tasks set to Workspace default follow your main model. Prices are estimates based on your saved model prices and usage.',
    how: [
      'Choose your AI provider, paste your key, pick your main model, and test the connection before saving.',
      'Under Models by task, leave tasks on Workspace default or choose a separate model for sorting, checks, writing, Company DNA, or Assistant chat.',
      'Optionally set up quick checks and limit web searches for research.',
      'Review AI costs and keep model prices updated so monthly spend and estimates stay accurate.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:assistant': {
    title: 'Assistant settings',
    short: 'Turn Ask IMT chat on or off, check its active model, and set the monthly token budget.',
    what: 'Assistant chat uses the model selected under Models by task. That model must pass the Assistant AI test before chat can be switched on.',
    how: [
      'Check which model Assistant chat uses and confirm it has passed the Assistant AI test.',
      'Set your monthly token budget and toggle Enable assistant chat when ready.',
      'Click Save assistant settings to apply changes across all active projects.',
    ],
    guide: guide('Spending limits, monthly budget, and feedback', 'spending-limits-monthly-budget-and-feedback'),
  },
  'settings:lead-library': {
    title: 'Google Drive catalog',
    short: 'Connect a shared Google Drive folder and check the company catalog.',
    what: 'Managers can check the files and company counts in a read-only Google Drive folder. Refreshing the catalog leaves your projects unchanged.',
    how: [
      'Set the Find contact limit for all projects. The default is 200 sites per hour. Set it to 0 to pause new reads. A domain is reused for 30 days.',
      'Share only the library folder with the service account as a Viewer.',
      'Upload the service folders first and manifest.json last.',
      'Paste the service account JSON key and folder link, then select Connect.',
      'After a change in Drive, select Refresh and check for skipped files.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:assistant-quality': {
    title: 'Assistant quality',
    short: 'Review aggregate Assistant usage, thumbs ratings, speed, cost, and latest evaluation.',
    what: 'Assistant quality summarises how often the team uses Ask IMT, thumbs-up rates by skill, monthly AI cost against budget, and the latest automated test run—without showing private chats.',
    how: [
      'Switch between 7, 30, and 90 days to inspect recent trends.',
      'Check By skill for thumbs-down reasons, average speed, and timeouts.',
      'Confirm Latest evaluation shows Passed for the current test version.',
    ],
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  'settings:flow-usage': {
    title: 'Flow usage',
    short: 'Check Flow credits and daily AI Studio voice requests.',
    what: 'IMT estimates workspace usage from successful kit uploads. Google may show a different balance because generations made outside IMT or never uploaded are missing here.',
    how: [
      'Flow renews at midnight Dubai time on your chosen day. Enter the monthly allowance and both clip rates to see the remaining credits. Each rate prices earlier unpriced clips of that length.',
      'Enter your AI Studio daily request limit. The reset defaults to midnight Pacific. The next reset is shown in Dubai time. Leave a limit blank to remove it.',
      'Compare the current Flow period by company kit or uploader. The daily voice column starts at the latest voice reset.',
      'Each replacement counts again. Warnings start at 80% and never prevent an upload.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:ai-service-log': {
    title: 'AI service log',
    short: 'Find delays and failures in AI requests.',
    what: 'Each row shows one engine attempt. IMT keeps the latest 5,000 attempts even when a service log is unavailable. Daily work runs on agy, which tries once more after a passing problem, so one job can show two attempts. Codex and Claude appear for bulk imports that use them and when a Manager put them on the fallback list. Older rows can show a handover from agy to Codex. Prompts and replies stay out of this log.',
    how: [
      'Choose a time range, engine, task or outcome to narrow the list.',
      'Compare the median with p90, the time within which 90% of attempts finished. Failures include timeouts and cancellations.',
      'Expand a duration to compare IMT and service timings, queue wait and response size.',
      'Open a job to see the related request in Request history.',
    ],
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  'settings:ai-workers': {
    title: 'AI workers',
    short: 'Manage the workers that check companies in bulk.',
    what: 'IMT shows how many companies are waiting and how many each worker is checking. agy and any agy worker you add do the daily AI work. Codex and Claude help through the fallback list or when attached to a bulk import. Even with an empty list, Flow kits can use Codex when agy Claude’s weekly allowance runs out. New kits return to agy when it renews. Managers can turn this off in Project settings. A pause stops new bulk checks and skips a paused fallback. A check of one company still runs on agy. Checks in progress finish first.',
    how: [
      'Compare the number waiting with the number being checked. The counts refresh every five seconds. Select agy, Codex or Claude to open its workers.',
      'Under When agy can’t answer, choose who takes daily work when agy is full or fails, in order, and select Save order. An added agy worker on this list helps only in its place there.',
      'See how much of its 5-hour and weekly limits each worker has used and when they renew. A worker shows only the limits it reports.',
      'In Data audit, choose 1 to 60 companies at a time, reader families, workers and how much of each week to keep. Select Save audit workers to apply changes on the next reading. Each company needs two different families. Sonnet and Opus both count as Claude. Only agy runs Gemini.',
      'Pause or resume one worker or the whole team. To limit simultaneous checks, change Companies at a time and select Save. The main agy takes up to 50.',
      'To add a worker, choose agy, Codex or Claude, open its sign-in link and follow the steps. Use another account for more usage: workers on one account share its limit.',
    ],
    guide: guide('Bulk AI qualification guard rails', 'bulk-ai-qualification-guard-rails'),
  },
  'settings:bulk-import': {
    title: 'Bulk import',
    short: 'Bring companies in from the library and check them in one run.',
    what: 'Managers can save a search and run it now or on a schedule. IMT skips companies already in the workspace. Each project runs one import at a time.',
    how: [
      'Choose New bulk import, name it and pick a project, services and countries.',
      'Set the total and split. Check the preview for any shortfall before you save.',
      'Keep agy only or choose the workers for this import, a DNA check for companies that score well, a start time and who gets the companies.',
      'Use Save and start to run now, or Save for a schedule. Run now adds a run without changing the schedule. Non-stop starts a new run whenever one ends.',
      'Pause, resume or stop a run at the top. Handled elsewhere counts companies checked outside the run, archived or removed.',
      'History shows final counts and any shortfall. Choose Show more for 20 older runs.',
    ],
    guide: guide('Bulk import', 'bulk-import'),
  },
  'settings:audit': {
    title: 'Audit history & request history',
    short: 'Filter workspace audit events, sign-in records, and export Audit history CSV.',
    what: 'Audit history records administrative, account, project, and safety actions across the workspace without storing private notes or message bodies.',
    how: [
      'Filter by Person, Project, Action, or date range and click Filter.',
      'Review entries to trace who changed settings, access, or records and when.',
      'Click Download CSV to save a spreadsheet copy for compliance review.',
    ],
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  'settings:brands': {
    title: 'Brands & voice kits',
    short: 'Manage workspace brands, colours, and each brand’s Voice and proof kit.',
    what: 'Brands define the sender identities your team uses when contacting companies, plus each brand’s tone rules, approved proof points, and banned phrases for AI drafting.',
    how: [
      'Add a brand with its display name and colour, or archive brands you no longer use.',
      'Expand Voice and proof kit on any brand to set tone rules, proof points with internal source notes, and banned phrases.',
      'Save the kit to guide future AI drafts. Review each draft before sending.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  'settings:lists': {
    title: 'Lanes & channels',
    short: 'Customise the lane and acquisition channel options available across projects.',
    what: 'Controls the shared list of business lanes and marketing channels used to tag companies, campaigns, and assignment rules.',
    how: [
      'Add a new lane or channel name and save to make it available in dropdowns.',
      'Keep names short and consistent so filters and reports stay clean.',
      'Remove or rename unused entries carefully.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:dna': {
    title: 'Company DNA & scheduled refresh',
    short: 'Configure Company DNA questions and automatic off-peak website refresh limits.',
    what: 'Choose DNA questions and schedule website checks for companies with a current fit score of 50 or more.',
    how: [
      'Add, reorder, or edit global or per-project DNA questions.',
      'Set a daily limit on website checks and a monthly limit on AI tokens.',
      'Save your settings. A website change can suggest a fresh qualification check. You decide whether to run it.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:outreach': {
    title: 'Qualification, outreach & targets',
    short: 'Configure qualifying score threshold, contact rhythm, audit caps, working hours, and weekly targets.',
    what: 'Sets workspace defaults for qualifying score guidance, contact timing, weekly audit limits, video replies, booking hours, and weekly scorecard targets.',
    how: [
      'Review each card and adjust thresholds, working hours, or weekly activity targets to fit your team.',
      'Email verification is on by default for checks on multiple companies. Configure System email first. Managers can turn verification off here. Single checks always skip this step.',
      'Set the BDA batch size and rolling hourly limit for individual checks across projects.',
      'Set a monthly qualification limit in USD or leave it blank. Unpriced usage only counts tokens. Managers set model prices in AI cost.',
      'Save each section after editing.',
      'Changes guide future decisions, call booking slots, and scorecard comparisons without rewriting past records.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:discovery': {
    title: 'Discovery & signal providers',
    short: 'Connect optional external search and job-board integrations for finding companies and signals.',
    what: 'Configures optional search, places, and job-signal connections along with monthly usage caps to keep spending predictable.',
    how: [
      'Open the provider panel you want to configure and paste its credentials.',
      'Set monthly usage limits to control spend.',
      'Test the connection and save.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:alerts': {
    title: 'Real-time alert webhooks',
    short: 'Choose which project events send bell alerts or real-time HTTPS webhook notifications.',
    what: 'Managers can send alerts about waiting hand-offs, won or lost deals and paused mailboxes to a project webhook. Call reminders go to the caller.',
    how: [
      'Select a project and choose Bell or Bell + Webhook for each eligible alert.',
      'Paste a public HTTPS URL and click Send test to verify delivery.',
      'Save your settings. Webhook alerts omit contact details and message text.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:system-email': {
    title: 'System email & sign-up domains',
    short: 'Configure workspace system email for invites, resets, and Monday summaries, plus allowed sign-up domains.',
    what: 'System email sends account invites, password resets, bulk AI verification codes and Monday summaries (never project outreach), and Sign-up domains lists exact domains allowed for self-sign-up.',
    how: [
      'Enter your system mail server details, test delivery, and save.',
      'Add exact work email domains under Sign-up domains if you want teammates to self-register.',
      'Keep system email healthy so invitations and Monday summaries arrive reliably.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:integrations': {
    title: 'Integrations',
    short: 'Connect Chrome extension, Google or Microsoft Calendar, Slack alerts, and WhatsApp links.',
    what: 'Connects IMT with your everyday tools—Chrome capture and company status, one-way calendar sync for booked calls, Slack alerts and /imt lookups, and WhatsApp click-to-chat links.',
    how: [
      'Managers set up Calendar and Slack apps and can switch on WhatsApp links. WhatsApp requires the contact’s consent.',
      'Each team member connects their own Google/Microsoft calendar, Slack alerts, or Chrome extension below.',
      'Disconnect personal integrations from their settings when you no longer need them.',
    ],
    guide: guide('Integrations', 'integrations'),
  },
} as const satisfies Record<string, PageHelpEntry>;

export type PageHelpId = keyof typeof pageHelp;

/** Compile-time check: every top-level View in shared/project-nav.ts has a registry entry. */
const _allViewsCovered: Record<View, PageHelpEntry> = pageHelp;
void _allViewsCovered;

export function getPageHelp(id: PageHelpId): PageHelpEntry {
  return pageHelp[id];
}

export function getNavDescription(id: PageHelpId): string {
  return pageHelp[id].short;
}
