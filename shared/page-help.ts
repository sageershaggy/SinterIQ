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

const GUIDE_BOOK = 'docs/guides/imt-guide-book.md';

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
      'Start with the top priority cards for replies, hand-offs, or companies waiting for a check.',
      'Open any company directly from its row to check details, reply, or log a call.',
      'Check the recent website changes list to spot fresh reasons to reach out.',
      'Use Add companies or switch projects from the sidebar whenever you need to move on.',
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
      'Search by project name or filter to find the workspace you want.',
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
      'Update your Monday summary email, password, Calendar, Slack, or Chrome connection from your account sections.',
      'Use the quick links near the top to jump straight to the setup guide, Audit history, or Assistant quality.',
      'Save each settings card separately; changes apply right away unless you are in read-only View as mode.',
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
    what: 'The setup checklist walks a Manager through the five steps needed to get a workspace ready for daily work. Progress updates automatically as you save each step.',
    how: [
      'Open each numbered card in order and fill in your workspace and brand details.',
      'Create your first project, capture its website, and draft qualification rules.',
      'Add a project mailbox, bring in your first companies, and invite teammates, or skip optional steps for later.',
      'Click Finish setup once the required steps are complete.',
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
    short: 'Browse, filter, add, assign, qualify, and manage all companies in this project.',
    what: 'Companies is your main working list for every business in this project. Use it to add new companies, filter your queue, run qualification checks, and open individual records.',
    how: [
      'Pick a built-in view (All companies, Mine, Unassigned) or a saved view next to the title.',
      'Use Search and Filters to narrow by stage, owner, fit score, channel, email availability, or days without activity.',
      'Use Add companies to upload a file, log an inquiry, enter one company, or search online.',
      'Select rows to run bulk actions such as assigning, qualifying, drafting emails, or archiving.',
    ],
    roles: {
      admin: 'Managers see every company in the project, can assign to any BDA, export CSVs, and archive or merge records.',
      researcher: 'BDAs open on Mine by default, can take unassigned companies, run checks, and qualify companies.',
      sales: 'Sales can browse and filter companies, add a company or inquiry, and open records to track calls and deals.',
    },
    guide: guide('Saved views and filters on Companies', 'saved-views-and-filters-on-companies'),
  },
  campaigns: {
    title: 'Campaigns',
    short: 'Track inbound marketing campaigns, hosted forms, members, and won revenue payback.',
    what: 'Campaigns track where inbound companies come from—such as ads, events, or hosted forms—and measure how much won revenue each campaign brings back.',
    how: [
      'Review the table to compare company counts, qualified fits, interested prospects, and campaign spend.',
      'Click any campaign or Payback & members to view first-touch and even-split won revenue alongside member companies.',
      'Open Form or Submissions on a campaign to test its hosted form or review incoming entries.',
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
      admin: 'Managers can add or remove companies, update member status, edit campaign spend, and rotate or view form links.',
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
      'Paste a public post in Add a post, send one with the Chrome extension, or collect from configured signal sources.',
      'Filter signals by status or search text to focus on new posts.',
      'Review each post and accept promising signals or dismiss irrelevant ones.',
      'Use accepted signals as evidence when checking and contacting companies.',
    ],
    roles: {
      admin: 'Managers can configure automated signal sources in addition to capturing, reviewing, and accepting posts.',
      researcher: 'BDAs can add posts, review incoming signals, accept strong buying signs, and link them to companies.',
    },
    guide: guide('Finding and enriching companies', 'finding-and-enriching-companies'),
  },
  pipeline: {
    title: 'Pipeline',
    short: 'Visualise companies by stage on Kanban or Table, plus weekly movement and forecast.',
    what: 'Pipeline shows every active company arranged by stage so you can spot stalled deals, check weekly changes, and review expected monthly revenue.',
    how: [
      'Check What moved since Monday and expand Forecast to compare targets against won, expected, and weighted revenue.',
      'Use saved views, owner, inactivity, and sort controls at the top to focus on the right companies.',
      'Switch between Kanban and Table views, or click Open in Companies to work on the filtered list.',
      'Drag a card or use Move to advance a company to an allowed stage; moving backward asks for a reason.',
    ],
    roles: {
      admin: 'Managers see every owner and can move qualified companies across allowed stages or reopen Not a fit companies.',
      researcher: 'BDAs can track their companies across stages and move companies through BDA stages after qualification.',
      sales: 'Sales can monitor forecast totals and move handed-over companies at Replied or later into Proposal.',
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
    what: 'My tasks lists every open and completed follow-up task in this project, grouped by Overdue, Today, Upcoming, and No date so nothing slips through.',
    how: [
      'Click Add a task, give it a clear title, and optionally attach a due date or a company.',
      'Use the filter buttons (Open, Overdue, Today, Upcoming, No date, Completed) to narrow your list.',
      'Tick the checkbox to complete a task, untick it to reopen, or delete tasks you no longer need.',
    ],
    roles: {
      admin: 'Managers can filter by teammate, assign tasks to any active project member, and reassign tasks whose owner was removed.',
      researcher: 'BDAs see and manage their own tasks plus company tasks on companies they open.',
      sales: 'Sales sees and manages their own tasks plus company tasks on companies they open.',
    },
    guide: guide('My tasks and the bottom-right utility bar', 'my-tasks-and-the-bottom-right-utility-bar'),
  },
  funnels: {
    title: 'Sequences',
    short: 'Build multi-step follow-up sequences, reusable templates, Outbox, and email reports.',
    what: 'Sequences groups your project’s email outreach tools in one place: multi-step follow-up sequences, approved templates and snippets, scheduled Outbox emails, and performance reports.',
    how: [
      'Use the tabs below to switch between Sequences, Templates & snippets, Outbox, and Email reports.',
      'Ensure this project has a ready mailbox before activating a sequence.',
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
    what: 'Outreach sequences send up to four scheduled follow-up steps—emails, call tasks, tasks, or automatic stops—while honouring replies, bounces, opt-outs, and the three-email recipient limit.',
    how: [
      'Filter or search existing sequences by status, type, audience, or performance.',
      'Open a sequence to inspect each step, check enrolled companies, or pause one company without affecting others.',
      'Check that a matching brand mailbox and copy address are ready before clicking Review & start.',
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
    what: 'Templates & snippets stores reusable email drafts and short slash-command snippets for this project. Managers approve project templates so the whole team sends consistent, verified copy.',
    how: [
      'Switch between Templates and Snippets at the top of the library.',
      'Click New template to draft a Whole project or Only me template with merge fields.',
      'Use Preview against a real qualified company to check formatting and first-email rules before approving.',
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
      'Click Cancel to draft to stop a queued message safely, or Restore draft on a blocked or cancelled email.',
    ],
    roles: {
      admin: 'Managers see scheduled emails across the whole project and can edit or cancel any queued row.',
      researcher: 'BDAs see and manage their own scheduled emails and can restore their own blocked or cancelled messages to drafts.',
    },
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'funnels:reports': {
    title: 'Email reports',
    short: 'Compare reply rates across template revisions, sequence steps, and send times.',
    what: 'Email reports summarises outreach performance by template revision, sequence step, and recipient-local send time so your team can see what actually earns human replies.',
    how: [
      'Check Results by template revision to compare human replies, positive replies, calls booked, and hand-offs.',
      'Review Results by sequence step to spot which follow-up step performs best.',
      'Check Best send times (estimated from each company’s country); small samples show “too few” to avoid misleading rates.',
    ],
    guide: guide('Brand voice kit, templates, sequences, Outbox, and reports', 'brand-voice-kit-templates-sequences-outbox-and-reports'),
  },
  inbox: {
    title: 'Inbox',
    short: 'Read and answer incoming replies matched to companies in this project.',
    what: 'Inbox gathers email replies that were matched to companies in this project, sorted by wait time so your team can answer within the working-hour target.',
    how: [
      'Start on the Waiting tab to see unanswered replies ordered by how long they have waited.',
      'Click a reply to read the full thread, classify or triage it, or send a direct answer.',
      'Click Give to Sales when a prospect is ready for a Sales call, or handle possible opt-out flags carefully.',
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
      'Use Give to Sales to pass the company over with a clear note.',
      'Open the company page if you need full context or contacts.',
    ],
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  'inbox:all': {
    title: 'Inbox · All',
    short: 'Every matched reply in this project, including answered and handled threads.',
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
    what: 'Calls puts every company ready for a phone or video call in one queue, combining due callbacks, scheduled calls, and sequence call steps. Logging a call never changes a company’s qualification.',
    how: [
      'Choose Me, Everyone, or a teammate in Assigned to, then pick a focus filter such as Due now or Call booked.',
      'Review each company’s contact details, call opener, and last outcome before dialling.',
      'Log the outcome after each call, download a calendar invite, or open Prepare for this call for a quick brief.',
    ],
    roles: {
      admin: 'Managers can view any team member’s call queue and log or update calls across the project.',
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
      'Start on New hand-offs and click Take it to claim a company you can follow up with.',
      'Move across the step tabs—Schedule call, Call booked, Offer, Later, and Closed—to see what needs action next.',
      'Book calls within working hours, open Prepare for this call before dialling, and record outcomes or signed terms.',
      'Use the saved view picker and sort dropdown to filter to Mine, Unassigned, or specific teammates.',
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
      'Click Take it to claim ownership (first come, first served).',
      'Open the company record if you want to check DNA or prior replies first.',
    ],
    guide: guide('Taking hand-offs and booking calls', 'taking-hand-offs-and-booking-calls'),
  },
  'sales:schedule': {
    title: 'Sales leads · Schedule call',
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
    title: 'Sales leads · Offer',
    short: 'Companies with active proposals or open deals waiting for a decision.',
    what: 'Offer tracks companies in Proposal or post-call evaluation where you are working toward a Won or Lost decision.',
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
    what: 'Later holds companies that asked to reconnect in the future. They return to their owner automatically on the chosen date.',
    how: [
      'Check each company’s return date and reason.',
      'Leave future-dated companies until they come due, or open one to review notes.',
      'Schedule a call once the return date arrives.',
    ],
    guide: guide('Managing deals, proposals, and forecast', 'managing-deals-proposals-and-forecast'),
  },
  'sales:closed': {
    title: 'Sales leads · Closed',
    short: 'Won and Lost hand-offs kept for revenue reporting and history.',
    what: 'Closed lists companies whose deals finished as Won or Lost, preserving signed terms, loss reasons, and competitors.',
    how: [
      'Review closed outcomes to check signed monthly values and common loss reasons.',
      'Click Open deal to view full history or add a new separate deal on a customer.',
      'Use Pipeline and Check outcomes to analyse win rates over time.',
    ],
    guide: guide('Managing deals, proposals, and forecast', 'managing-deals-proposals-and-forecast'),
  },
  training: {
    title: 'Training',
    short: 'Manage source documents, edit qualification rules, review suggestions, and publish versions.',
    what: 'Training defines what makes a company a good fit for this project. Add reference documents or websites, draft and refine criteria and exclusions, then publish a version so checks can run.',
    how: [
      'Upload documents, capture your website, or add notes to the training library.',
      'Click Train AI to draft updated rules from your sources, or edit criteria, exclusions, and service categories directly.',
      'Save your draft and resolve any open questions.',
      'Click Publish when ready so qualification checks use the new version.',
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
      'Click Project settings to update the project name, website, objective, or archive state.',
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
    short: 'Focus list of companies waiting for a human qualification decision.',
    what: 'Review queue filters Companies down to records that need human review—such as uncertain checks, outdated runs, or unreviewed results—without sending any email automatically.',
    how: [
      'Open each company from the queue to inspect its findings and evidence.',
      'Verify the website evidence and confirm whether it meets your published rules.',
      'Record your human decision (Qualified or Not a fit) and move on to the next company.',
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
      'Open the linked company’s Outreach tab or reply right from the reading pane.',
    ],
    guide: guide('Monitoring, replies, quality, and audit', 'monitoring-replies-quality-and-audit'),
  },
  'mailbox:outbox': {
    title: 'Mailbox · Outbox',
    short: 'Queued sequence and scheduled messages waiting to send from this project.',
    what: 'Mailbox Outbox lists queued outgoing messages waiting for delivery through this project’s mailboxes.',
    how: [
      'Filter by mailbox or search by recipient to find a specific queued email.',
      'Open a message to check its scheduled time and linked company.',
      'Jump to the company’s Outreach tab if you need to pause or edit before sending.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'mailbox:sent': {
    title: 'Mailbox · Sent',
    short: 'Delivered and attempted outreach emails sent from this project.',
    what: 'Mailbox Sent records emails sent or refused through this project’s mailboxes for easy auditing and follow-up.',
    how: [
      'Search by company, recipient, or subject to find a sent email.',
      'Select a row to read the exact message that went out.',
      'Use the company link to inspect replies or sequence status.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'mailbox:drafts': {
    title: 'Mailbox · My drafts',
    short: 'Your saved unsent email drafts across companies in this project.',
    what: 'My drafts lists your unsent email drafts for companies in this project so you can pick up where you left off.',
    how: [
      'Select any draft to preview its subject and body.',
      'Click the company link to continue editing, approving, or sending in the composer.',
      'Use the search box to find a draft by company name or subject.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  activity: {
    title: 'Research log',
    short: 'Inspect website research trails, searches run, and full project activity history.',
    what: 'Research log records every website lookup, research pass, and project activity event so you can trace exactly which pages were checked and what changed.',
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
    what: 'This tab shows every automated research and qualification lookup, including which pages were read and what new details were confirmed.',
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
      'Assign it or take ownership so someone owns the check.',
      'Check and qualify it before contacting.',
    ],
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'inquiries:waiting_for_check': {
    title: 'Inquiries · Waiting for a check',
    short: 'Assigned inbound companies still waiting for qualification and a human decision.',
    what: 'Waiting for a check shows inbound companies that have an owner but have not yet been checked and decided.',
    how: [
      'Open the company and review Company DNA and qualification findings.',
      'Mark it Qualified or Not a fit so contact details unlock when appropriate.',
      'Reply promptly once qualified.',
    ],
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'inquiries:overdue': {
    title: 'Inquiries · Overdue',
    short: 'Inbound companies waiting more than 4 working hours without action.',
    what: 'Overdue highlights inbound companies that have waited longer than 4 working hours so the team can act immediately.',
    how: [
      'Open the longest-waiting company first.',
      'Assign an owner, run the check, or reply so the prospect is not kept waiting.',
      'Managers can click Check overdue now to trigger overdue alerts immediately.',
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
  'assign-rules': {
    title: 'Assignment rules',
    short: 'Automatically route newly added unassigned companies to the right BDA or pool.',
    what: 'Assignment rules match newly added unassigned companies from top to bottom by country, industry, lane, channel, campaign, service fit, brand, or inquiry flag—and assign the first match automatically.',
    how: [
      'Click New rule to set matching conditions and choose a specific owner, an even-share BDA group, or Leave unassigned.',
      'Reorder rules so more specific rules run above broader ones—the first matching rule wins.',
      'Use the Test form to verify which rule matches a sample company.',
      'Click Apply rules to unassigned to preview and confirm assigning existing unassigned companies.',
    ],
    roles: {
      admin: 'Only Managers can view, test, edit, or apply assignment rules. Rules never overwrite an existing owner or assign to Sales.',
    },
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'website-forms': {
    title: 'Website forms',
    short: 'Create signed HTML forms for your own website that feed straight into Inquiries.',
    what: 'Website forms generates ready-to-paste signed HTML forms for your company website. Submissions arrive in Inquiries with consent wording and UTM marketing tags intact.',
    how: [
      'Click New website form, link it to a live campaign, and optionally restrict allowed website origins and daily limits.',
      'Open the form’s HTML snippet and paste it onto your website page.',
      'Use the row menu to copy the snippet, turn a form off, or rotate its link if a form address is ever exposed.',
    ],
    roles: {
      admin: 'Only Managers can create website forms, view signed snippets, or rotate form links.',
    },
    guide: guide('Assignment rules, Duplicates, Inquiries, and Website forms', 'lead-flow-assignment-rules-duplicates-inquiries-and-website-forms'),
  },
  'check-outcomes': {
    title: 'Do our checks find good customers?',
    short: 'Measure how qualification scores, rules, services, and sources turn into replies and wins.',
    what: 'This Manager report compares checked companies against real downstream results—human qualification, replies, booked calls, wins, and won revenue—to show whether your training rules spot good customers.',
    how: [
      'Read the top summary for mature companies (checked 30+ days ago) separated from Too new companies.',
      'Switch breakdown tabs below to compare Score band, Training version, Service, Source, and Month.',
      'Watch for Too few to tell badges on small samples before drawing conclusions.',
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
      'Compare positive reply, call booked, and won rates across score bands.',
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
      'Click any question row to read the full approved response.',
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
      'Check the top header and stage Path to see where the company is and what step comes next.',
      'Use the four tabs—Profile, Outreach, Qualification, and Activity—to move between research, messaging, evidence, and history.',
      'Remember that contact email and phone stay locked until a person marks the company Qualified on a current check.',
    ],
    roles: {
      admin: 'Managers can edit details, assign owners, qualify, choose brands, send outreach, manage deals, and archive or reopen the company.',
      researcher: 'BDAs check DNA, qualify companies, send outreach, log calls, and hand interested companies to Sales.',
      sales: 'Sales takes hand-offs, books calls, updates deals and next steps, moves companies to Proposal, and sends prepared video replies.',
    },
    guide: guide('Company page', 'company-page'),
  },
  'company:profile': {
    title: 'Profile',
    short: 'Company DNA facts, contacts, check status, brand, deals, and where the company came from.',
    what: 'Profile shows what you know about this company—verified Company DNA, people and buying roles, website changes, brand choice, Sales hand-off and deals, and inbound source details.',
    how: [
      'Review Contacts and buying roles (unlocked once a person qualifies the company).',
      'Inspect Company DNA answers and What changed to see verified quotes from public sources.',
      'Choose the company’s Brand before the first email is sent, and check Sales or Deal fields on the right.',
    ],
    guide: guide('Company page', 'company-page'),
  },
  'company:outreach': {
    title: 'Outreach',
    short: 'Write emails, review replies, manage sequences, log calls, and prepare WhatsApp or video.',
    what: 'Outreach is where you contact a qualified company—sending individual or scheduled emails, viewing replies, enrolling in sequences, logging calls, and preparing videos or WhatsApp links.',
    how: [
      'Use the section pills (Email / Replies, Sequences, Calls) to jump directly to the channel you need.',
      'Ensure the company is Qualified and has a Brand chosen before sending the first plain-text email.',
      'Track replies, sequence pauses, and logged calls in one place so every touch stays coordinated.',
    ],
    roles: {
      admin: 'Managers can compose and schedule emails, manage sequence enrollments, log calls, and hand companies to Sales.',
      researcher: 'BDAs can compose and schedule emails, enroll or pause sequences, log calls, and hand interested companies to Sales.',
      sales: 'Sales sees replies, prepared video replies, WhatsApp links, and calls; cold outreach and sequences are BDA/Manager tools.',
    },
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'company:outreach:email': {
    title: 'Outreach · Email & replies',
    short: 'Compose emails, schedule Send later, check replies, video replies, and WhatsApp.',
    what: 'Jump to the email composer, incoming replies, video reply tools, WhatsApp links, and sent email history.',
    how: [
      'Write or draft an email, use templates or / snippets, and send now or schedule Send later.',
      'Read matched incoming replies and answer directly or hand off to Sales.',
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
      'Use Pause or Resume early to hold or restart only this company.',
    ],
    guide: guide('Outreach, templates, Send later, and sequences', 'outreach-templates-send-later-and-sequences'),
  },
  'company:outreach:calls': {
    title: 'Outreach · Calls',
    short: 'Log call outcomes, review past call notes, and hand interested companies to Sales.',
    what: 'Jump to this company’s append-only call log to record a call result or review earlier conversations.',
    how: [
      'Pick the call outcome and add brief notes after speaking with the company.',
      'Set a callback date when someone asks you to call back.',
      'Use Give to Sales from a positive call when they are ready for Sales.',
    ],
    guide: guide('Replies, calls, practice, and giving to Sales', 'replies-calls-practice-and-giving-to-sales'),
  },
  'company:qualification': {
    title: 'Qualification',
    short: 'Rule-by-rule check reasoning, quoted website evidence, past runs, and feedback.',
    what: 'Qualification shows how this company scored against the project’s published rules, with verbatim website quotes, past checks, and human decisions.',
    how: [
      'Expand Reasoning to inspect every criterion, exclusion, service fit rating, and gap.',
      'Expand Evidence to check the exact pages and sources cited.',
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
      'Add a team comment to leave context for colleagues (comments stay internal).',
      'Scroll the timeline to see every email, call, stage move, and research update in order.',
      'Click any timeline row to jump straight to the matching tab or section.',
    ],
    guide: guide('Company page', 'company-page'),
  },

  // ---------------------------------------------------------------------------
  // Assistant panel & Chrome capture
  // ---------------------------------------------------------------------------
  assistant: {
    title: 'Assistant',
    short: 'Start my day brief plus Ask IMT for safe questions, drafts, briefs, and Confirm cards.',
    what: 'The Assistant panel starts with your no-AI Start my day brief and lets you ask Ask IMT for numbers, email drafts, call briefs, approved answers, or confirmed record updates.',
    how: [
      'Read Start my day for top priorities and due tasks without spending AI tokens.',
      'Type a question or click a suggested prompt to ask Ask IMT in plain English.',
      'Review every Confirm card carefully—nothing changes in IMT until you click Confirm.',
      'Rate answers with thumbs up or down to help Managers track assistant quality.',
    ],
    roles: {
      admin: 'Managers can ask across all project data, propose bulk assignments, and use Training coach from the Training page.',
      researcher: 'BDAs can draft emails, triage replies, run Why contact this company now?, practice calls, and find or fill companies.',
      sales: 'Sales can run Prepare for this call, practice calls, look up Approved answers, and draft prepared video replies.',
    },
    guide: guide('The assistant', '6-the-assistant'),
  },
  'extension-capture': {
    title: 'Review captured post',
    short: 'Review a public web page captured from the Chrome extension before saving to a project.',
    what: 'Review captured post lets you inspect the page captured by the IMT Chrome extension, pick the right project and save type, and check for duplicates before saving.',
    how: [
      'Choose the destination project from the Project selector.',
      'Pick whether to save the page as a Signal, Company DNA source, Company, or Contact.',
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
      'Click Save DNA source so DNA answers can quote it.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },
  'extension-capture:lead': {
    title: 'Capture as Company',
    short: 'Add a newly discovered business from the browser straight into your project.',
    what: 'Creates a new company record in the selected project and optionally queues a qualification check.',
    how: [
      'Confirm the company name and website address.',
      'Review any duplicate or cross-project warning before saving.',
      'Click Save company to add it to the project.',
    ],
    guide: guide('Chrome extension', 'integrations'),
  },
  'extension-capture:contact': {
    title: 'Capture as Contact',
    short: 'Save a business contact’s public details onto a company in your project.',
    what: 'Adds a person’s public contact details onto a matching company with extension provenance.',
    how: [
      'Confirm the company and the contact’s name and role.',
      'Check any email or phone extracted from the page.',
      'Click Save contact to attach them to the company.',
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
  'settings:mailboxes': {
    title: 'Workspace mailboxes',
    short: 'Overview of every project’s configured brand mailboxes, caps, and health.',
    what: 'Lists all mailboxes configured across your projects so Managers can monitor daily sending caps, bounce health, and DNS checks in one place.',
    how: [
      'Check each mailbox’s brand tag, DNS indicators, and active or paused status.',
      'Adjust daily caps or pause and resume mailboxes when needed.',
      'Open a project’s Mailbox page to add a new mailbox or edit credentials.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:ai': {
    title: 'AI provider, fast decisions & costs',
    short: 'Connect your AI provider, configure fast screening and web search, and track AI spend.',
    what: 'Controls which AI model runs qualification, drafting, and research, sets up fast screening and web search, and reports monthly AI usage and costs.',
    how: [
      'Choose your AI provider, paste your key, pick a model, and test the connection before saving.',
      'Optionally add a fast-screening key and web search cap for quicker triage and research.',
      'Review AI costs by feature and project, and keep model prices updated so totals stay accurate.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:assistant': {
    title: 'Assistant settings',
    short: 'Turn Ask IMT chat on or off and set the workspace monthly token budget.',
    what: 'Controls whether Ask IMT chat is switched on for your team and caps monthly workspace token spend.',
    how: [
      'Check the status badge to see whether the server lock, provider, key, and model chat test are ready.',
      'Set your monthly token budget and toggle Enable assistant chat when ready.',
      'Click Save to apply changes across all active projects.',
    ],
    guide: guide('Spending limits, monthly budget, and feedback', 'spending-limits-monthly-budget-and-feedback'),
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
      'Save changes so future AI drafts follow your brand guidelines automatically.',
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
    what: 'Sets the structured questions answered in Company DNA and controls whether IMT periodically re-reads qualified companies’ websites to spot changes.',
    how: [
      'Add, reorder, or edit global or per-project DNA questions.',
      'In Company refresh, leave automatic refresh off or enable it with daily and monthly spend caps.',
      'Save changes; scheduled refreshes only suggest requalification and never run checks on their own.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:outreach': {
    title: 'Qualification, outreach & targets',
    short: 'Configure qualifying score threshold, contact rhythm, audit caps, working hours, and weekly targets.',
    what: 'Sets workspace defaults for qualifying score guidance, contact timing, weekly audit limits, video replies, booking hours, and weekly scorecard targets.',
    how: [
      'Review each card and adjust thresholds, working hours, or weekly activity targets to fit your team.',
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
    what: 'Lets Managers configure per-project real-time HTTPS alert URLs for waiting hand-offs, won or lost deals, and paused mailboxes while keeping call reminders Bell-only.',
    how: [
      'Select a project and choose Bell or Bell + Webhook for each eligible alert.',
      'Paste a public HTTPS URL and click Send test to verify delivery.',
      'Save settings; webhook payloads never include contact emails, phones, or message bodies.',
    ],
    guide: guide('Core workspace settings', '8-admin-settings-integrations-and-one-time-upgrade-step'),
  },
  'settings:system-email': {
    title: 'System email & sign-up domains',
    short: 'Configure workspace system email for invites, resets, and Monday summaries, plus allowed sign-up domains.',
    what: 'System email sends account invites, password resets, and Monday summaries (never project outreach), and Sign-up domains lists exact domains allowed for self-sign-up.',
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
      'Managers set up the workspace app credentials first for Calendar, Slack, or WhatsApp.',
      'Each team member connects their own Google/Microsoft calendar, Slack alerts, or Chrome extension below.',
      'Disconnect any personal connection at any time with one click.',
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
