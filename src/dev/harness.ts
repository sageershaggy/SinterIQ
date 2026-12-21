/**
 * UI harness: the real app, fed fixture data through a stubbed fetch.
 *
 * Why it exists: every screen sits behind a sign-in, so a layout change could only be checked by
 * someone logged in to a real workspace. This lets a screen be opened and looked at directly,
 * with data shaped like the team's (a project of imported leads with blank fields, several
 * training versions, a lead with an email but no name).
 *
 * Writes use local fixtures only. Nothing persists across reloads.
 * Development only — see harness.html. Nothing here is imported by the production entry.
 */
import { harnessAssignees, leadFacets, leadsPage } from './lead-fixtures';
import { roles, type Role } from '../../shared/roles';
import type { DayBrief, DayItem } from '../../shared/assistant';
import type { ViewAsTarget } from '../../shared/view-as';
import { callStage } from '../../shared/calls';
import type { CallOutcome } from '../../shared/types';
import { shellRoutes } from './shell-fixtures';
import { contactEnrollments, emailRoutes, emailWrites } from './emailFixtures';
import { settingsRoutes, settingsWrites } from './settingsFixtures';
import { harnessPagesRead, harnessSearches } from './researchFixtures';
import { importWrite } from './importFixtures';
import { analysisRoutes, analysisWrite } from './analysisFixtures';
import { libraryRoutes } from './libraryFixtures';
import { fieldHistoryRoutes, lead8History } from './fieldHistoryFixtures';
import { extensionRoutes, installExtensionFixture } from './extensionFixtures';
import { signalsFixture, sourceQueriesFixture } from './signalsFixtures';

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
/** A local calendar day, `offset` days from today, as YYYY-MM-DD (call next-action dates). */
const day = (offset: number) => {
  const d = new Date(now + offset * 86_400_000);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
};

const rubric = {
  summary:
    'COMPANY\nInnovista Digital Solutions FZ-LLC — a digital marketing and AI solutions agency based in Ras Al Khaimah, UAE, serving clients across the UAE/GCC and internationally on a remote delivery model.\nWebsite: innovistadigi.com · Email: contact@innovistadigi.com · Phone: +971-501201731',
  criteria: [
    'Business type is an SMB, startup, or growing e-commerce/service business — a real commercial entity, not an individual or hobbyist.',
    'Company size is roughly 2–200 employees, where marketing and technology decisions are made quickly and without long procurement cycles.',
    'Has a clear need matching an Innovista service: a new or redesigned website, e-commerce build, UI/UX work, SEO or digital marketing, AI workflow automation, custom AI development, or AI-based admin support.',
    'Shows an evidenced website or digital gap: outdated or slow site, no mobile responsiveness, weak search visibility, or manual processes an AI workflow could replace.',
  ],
  exclusions: [
    'The company cannot be verified as a genuine business through its website, LinkedIn company profile, or another reliable public business source.',
    'The company is permanently closed, dormant, inactive, or no longer operating.',
    'The record is a duplicate of an existing database entry — match on company name, website domain, email address, phone number, and LinkedIn company profile where available.',
    'The prospect is already an existing Innovista client, an active sales opportunity, or a contact already approached for the same campaign, unless the record represents a genuinely new opportunity.',
  ],
  questions: [],
  categories: [
    {
      name: 'Website development',
      description: 'An outdated, slow or missing website, or no way to book or buy online.',
    },
    {
      name: 'AI workflow automation',
      description: 'Enquiries, bookings or admin handled by hand that a workflow could take over.',
    },
    {
      name: 'Digital marketing and SEO',
      description: 'Weak search visibility, no campaigns or an inactive social presence.',
    },
    { name: 'App development', description: 'Customers or field staff who would use an app.' },
  ],
};

const project = {
  id: 2,
  name: 'Innovista Research',
  description: '',
  website: 'https://innovistadigi.com',
  revision: 10,
  trained_revision: 10,
  active_version: 10,
  rubric,
  lead_count: 198,
  qualified_count: 0,
  review_count: 198,
  source_count: 3,
  member_count: 2,
  pending_feedback_count: 0,
  is_starter: false,
  preserved_lead_count: 0,
  preserved_contact_count: 0,
  preserved_activity_count: 0,
  created_at: '2026-09-12T08:00:00.000Z',
  updated_at: ago(30),
};

// Real sentences, repeated to the lengths the team's library has, so the graph view's links
// between sources and rules are the ones a real library would draw.
const fill = (text: string, length: number) =>
  text.repeat(Math.ceil(length / text.length)).slice(0, length);
const siteText =
  'Innovista Digital Solutions builds websites, e-commerce stores and UI/UX for startups and growing SMB service businesses. We run SEO and digital marketing, and design AI workflow automation and custom AI development that replace manual processes. ';
const notesText =
  'A lead is qualified when it is a genuine business with a working website, roughly 2 to 200 employees, and a visible digital gap such as an outdated website or weak search visibility. Exclude companies that are permanently closed or dormant, duplicates of an existing record, and existing clients already approached in the same campaign. ';
const templatesText =
  'Subject: A faster website for your business. Hello, we noticed your website could load faster on mobile and rank better in search. Innovista helps growing businesses with redesigned websites, e-commerce and AI automation. ';
const sources = [
  {
    id: 1,
    project_id: 2,
    title: 'innovistadigi.com',
    kind: 'website',
    url: 'https://innovistadigi.com',
    content: fill(siteText, 8503),
    filename: '',
    sha256: 'a',
    created_at: '2026-09-12T08:05:00.000Z',
  },
  {
    id: 2,
    project_id: 2,
    title: 'A lead is qualified when they meet most of these:',
    kind: 'note',
    url: '',
    content: fill(notesText, 551),
    filename: '',
    sha256: 'b',
    created_at: '2026-09-12T08:10:00.000Z',
  },
  {
    id: 3,
    project_id: 2,
    title: 'Email_Templates.csv',
    kind: 'document',
    url: '',
    content: fill(templatesText, 9151),
    filename: 'Email_Templates.csv',
    sha256: 'c',
    created_at: '2026-09-17T08:00:00.000Z',
  },
];

const versions = Array.from({ length: 10 }, (_, index) => ({
  version: 10 - index,
  created_at: index === 0 ? ago(60) : ago(60 * 24 * (index < 8 ? 1 : 6)),
  created_by: 'Workspace Administrator',
}));

// Shaped like the real log: runs of the same action, which is what the overview has to group.
const activity = [
  ['training.published', 'Version 10 approved for qualification.', 45],
  ['training.rubric_saved', 'Draft qualification rules updated.', 52],
  ['training.rubric_saved', 'Draft qualification rules updated.', 58],
  ['training.rubric_saved', 'Draft qualification rules updated.', 63],
  ['training.published', 'Version 9 approved for qualification.', 60 * 26],
  ['leads.imported', '198 leads imported from Hawaii_91226_1.csv.', 60 * 27],
  ['source.added', 'Email_Templates.csv added to the source library.', 60 * 24 * 6],
].map(([action, detail, minutes], index) => ({
  id: index + 1,
  action,
  detail,
  actor: 'Workspace Administrator',
  created_at: ago(minutes as number),
}));

const lead = {
  id: 7,
  project_id: 2,
  name: 'The Chopin Law Firm LLC',
  website: '',
  country: '',
  industry: '',
  notes: '',
  revision: 1,
  status: 'UNREVIEWED',
  score: null,
  confidence: null,
  latest_run_id: null,
  training_version: null,
  qualified_revision: null,
  contact_name: '',
  contact_role: 'Attorney',
  contact_email: 'Justin@chopinlawfirm.com',
  contact_phone: '',
  city: '',
  employee_count: '',
  assigned_to: null,
  assigned_at: null,
  assigned_to_name: null,
  call_count: 0,
  next_step: 'NONE',
  stale: false,
  reviewed: false,
  created_at: ago(60 * 27),
  updated_at: ago(60 * 27),
  runs: [],
  reviews: [],
  feedback: [],
  calls: [
    {
      id: 2,
      project_id: 2,
      lead_id: 7,
      outcome: 'CALLBACK',
      notes: 'Reception asked us to call Justin back after the hearing.',
      next_action_at: day(2),
      created_by: 'Workspace Administrator',
      created_at: ago(90),
    },
    {
      id: 1,
      project_id: 2,
      lead_id: 7,
      outcome: 'NO_ANSWER',
      notes: '',
      next_action_at: null,
      created_by: 'Workspace Administrator',
      created_at: ago(60 * 26),
    },
  ],
  // Stage and CRM layer (src/LeadStatus.tsx, src/LeadComments.tsx).
  stage: 'CONTACTED',
  stage_changes: [
    {
      id: 1,
      from_status: 'QUALIFIED',
      to_status: 'CONTACTED',
      created_by: 'IMT',
      created_at: ago(95),
      cause: 'system',
      reason: '',
    },
  ],
  pipeline_status: 'CONTACTED',
  pipeline_changes: [
    {
      id: 1,
      from_status: 'QUALIFIED',
      to_status: 'CONTACTED',
      created_by: 'IMT',
      created_at: ago(95),
      cause: 'system',
      reason: '',
    },
  ],
  comments: [
    {
      id: 1,
      lead_id: 7,
      author: 'Workspace Administrator',
      body: 'Small firm, but they asked about a new website twice. Worth a proper call.',
      created_at: ago(80),
      updated_at: null,
      can_edit: true,
      can_delete: true,
    },
  ],
  emails: [],
  campaigns: [],
  outreach_events: [],
  outreach_status: 'NOT_CONTACTED',
};

// The Calls page: one row per call stage, with an overdue, a due-today and a later next action.
const caller = (
  lead_id: number,
  name: string,
  contact: [string, string, string, string],
  place: [string, string],
  person: [number, string],
  call: null | [string, string | null, number, number],
) => ({
  lead_id,
  name,
  contact_name: contact[0],
  contact_role: contact[1],
  contact_phone: contact[2],
  contact_email: contact[3],
  city: place[0],
  country: place[1],
  assigned_to: person[0],
  assigned_to_name: person[1],
  assigned_at: ago(60 * 30),
  call_status: call?.[0] ?? null,
  call_stage: callStage((call?.[0] ?? null) as CallOutcome | null),
  last_call_at: call ? ago(call[2]) : null,
  last_call_by: call ? person[1] : null,
  last_call_notes: '',
  call_count: call?.[3] ?? 0,
  next_action: !call
    ? 'Make the first call'
    : (
        {
          CALLBACK: 'Call back',
          FOLLOW_UP: 'Follow up',
          NO_ANSWER: 'Try again',
          INTERESTED: 'Book a meeting',
          NOT_INTERESTED: 'No further calls',
          CONNECTED: 'Record the outcome',
        } as Record<string, string>
      )[call[0]],
  next_action_at: call?.[1] ?? null,
});
const callQueue = {
  assignee: 'all',
  truncated: false,
  people: [
    { id: 1, name: 'Workspace Administrator' },
    { id: 3, name: 'Qudsiya Researcher' },
  ],
  rows: [
    caller(
      11,
      'Harbour Dental Clinic',
      ['Mariam Haddad', 'Practice manager', '+971 4 555 0101', 'mariam@harbourdental.ae'],
      ['Dubai', 'AE'],
      [3, 'Qudsiya Researcher'],
      ['CALLBACK', day(-1), 60 * 28, 2],
    ),
    caller(
      7,
      'The Chopin Law Firm LLC',
      ['', 'Attorney', '', 'Justin@chopinlawfirm.com'],
      ['', ''],
      [1, 'Workspace Administrator'],
      ['FOLLOW_UP', day(0), 90, 2],
    ),
    caller(
      12,
      'Amusement Whitewater (L.L.C)',
      ['', '', '+971 4 339 1234', 'dmaww@emirates.net.ae'],
      ['Dubai', 'AE'],
      [3, 'Qudsiya Researcher'],
      ['CALLBACK', day(3), 60 * 5, 1],
    ),
    caller(
      13,
      'Kaimana Surf Supply',
      ['Leilani Kahale', 'Owner', '+1 808 555 0199', 'leilani@kaimanasurf.com'],
      ['Honolulu', 'US'],
      [1, 'Workspace Administrator'],
      null,
    ),
    caller(
      14,
      'Pacific Rim Logistics',
      [
        'Daniel Cho',
        'Operations director',
        '+1 808 555 0142',
        'daniel.cho@pacificrimlogistics.com',
      ],
      ['Kapolei', 'US'],
      [3, 'Qudsiya Researcher'],
      ['INTERESTED', null, 60 * 50, 3],
    ),
    caller(
      15,
      'North Shore Bakehouse',
      ['', 'Owner', '+1 808 555 0170', ''],
      ['Haleiwa', 'US'],
      [1, 'Workspace Administrator'],
      ['NOT_INTERESTED', null, 60 * 72, 1],
    ),
  ],
};

// A lead that research and qualification have both been through: the lead page's full state.
const site = 'https://amusement-whitewater.example.com';
const researched = {
  ...lead,
  id: 8,
  name: 'Amusement Whitewater (L.L.C)',
  website: site,
  country: 'United Arab Emirates',
  city: 'Dubai',
  industry: 'Water ride design and installation',
  // Typed into the record; the website gives another headcount (the run's conflicts below).
  employee_count: '20',
  contact_role: '',
  contact_email: 'dmaww@emirates.net.ae',
  notes: 'Imported from the GCC events list. Met at the leisure expo.',
  // The events list's own columns, kept with the lead and cited as "Your lead list".
  list_data: {
    Event: 'GCC Leisure Expo 2026',
    Stand: 'Hall 2, B14',
    'Exhibitor category': 'Water parks and rides',
  },
  revision: 3,
  status: 'QUALIFIED',
  score: 75,
  confidence: 82,
  latest_run_id: 31,
  training_version: 10,
  qualified_revision: 3,
  next_step: 'SEND_EMAIL',
  outreach_status: 'NOT_CONTACTED',
  service_fit: [
    { category: 'Website development', fit: 'GOOD' },
    { category: 'AI workflow automation', fit: 'GOOD' },
    { category: 'Digital marketing and SEO', fit: 'POSSIBLE' },
  ],
  // A researched person already in a campaign (People at this company, emailFixtures.ts).
  campaigns: contactEnrollments,
  runs: [
    {
      id: 31,
      lead_id: 8,
      project_id: 2,
      training_version: 10,
      lead_revision: 3,
      provider: 'openai_compatible',
      model: 'gpt-4.1-mini',
      created_at: ago(40),
      created_by: 'Workspace Administrator',
      // Cited ids link to these pages; the lead record has no page and stays a plain tag.
      evidence: [
        {
          id: 'E1',
          kind: 'lead_record',
          title: 'User-provided lead record (unverified)',
          url: '',
          content: '{"name":"Amusement Whitewater (L.L.C)"}',
          captured_at: ago(40),
        },
        {
          id: 'E2',
          kind: 'website',
          title: 'amusement-whitewater.example.com/',
          url: site + '/',
          content:
            'Amusement Whitewater designs and installs water rides and splash parks. Amusement Whitewater employs 45 people across design, fabrication and installation.',
          captured_at: ago(40),
        },
        {
          id: 'E3',
          kind: 'provided_list',
          title: 'Your lead list (provided data)',
          url: '',
          content:
            'Event: GCC Leisure Expo 2026\nStand: Hall 2, B14\nExhibitor category: Water parks and rides',
          captured_at: ago(40),
        },
      ],
      result: {
        decision: 'QUALIFIED',
        score: 75,
        confidence: 82,
        summary:
          'A Dubai company that designs and installs water rides, with an outdated website and manual enquiry handling that an Innovista website and automation project could address.',
        blockers: [],
        opportunity: {
          summary:
            'Enquiries arrive through a contact form with no booking or follow-up; a rebuilt site with an AI enquiry workflow would answer resorts the same day.',
          source_ids: ['E2'],
        },
        criteria: rubric.criteria.map((criterion, index) => ({
          criterion,
          outcome: index === 1 ? 'UNKNOWN' : 'MATCH',
          evidence:
            index === 1
              ? 'The record says 20 employees; the company’s website gives 45. Confirm which is current.'
              : index === 0
                ? 'The website describes an operating company, and it exhibits at the GCC Leisure Expo.'
                : 'The company website describes this directly.',
          source_ids: index === 1 ? [] : index === 0 ? ['E2', 'E3'] : ['E2'],
        })),
        exclusions: rubric.exclusions.map((criterion) => ({
          criterion,
          outcome: 'NO_MATCH',
          evidence: 'The website shows an operating company with current projects.',
          source_ids: ['E2'],
        })),
        service_fit: [
          {
            category: 'Website development',
            fit: 'GOOD',
            reason: 'The site has no booking or quote request, only a contact form.',
            source_ids: ['E2'],
          },
          {
            category: 'AI workflow automation',
            fit: 'GOOD',
            reason: 'Resort enquiries are answered by hand from a shared inbox.',
            source_ids: ['E2'],
          },
          {
            category: 'Digital marketing and SEO',
            fit: 'POSSIBLE',
            reason: 'Projects are listed, but there is no news or campaign page.',
            source_ids: ['E2'],
          },
          {
            category: 'App development',
            fit: 'NONE',
            reason: 'Nothing on the site points to customers or staff who would use an app.',
            source_ids: [],
          },
        ],
        conflicts: [
          {
            field: 'employee_count',
            record_value: '20',
            found_value: '45',
            quote:
              'Amusement Whitewater employs 45 people across design, fabrication and installation.',
            source_ids: ['E2'],
          },
        ],
        gaps: ['The record and the website give different company sizes (20 and 45).'],
        next_steps: ['Confirm the team size on the first call.'],
        outreach: {
          contact_name: '',
          contact_role: '',
          contact_source_ids: [],
          why_qualified: 'Operating SMB with a clear website and automation need.',
          call_script: 'Ask how enquiries from the website reach the sales team today.',
        },
        research: {
          ran: true,
          origin: 'qualification',
          website: site,
          website_found: true,
          filled: ['website', 'industry', 'city'],
          contacts_added: 3,
          checked: ['Candidate websites checked: amusement-whitewater.example.com.'],
          searches: harnessSearches(site),
        },
        pages_read: harnessPagesRead(site),
      },
    },
  ],
};
const researchProfile = {
  citations: [
    {
      field: 'website',
      value: site,
      evidence: '',
      source_url: site,
      created_at: ago(41),
      created_by: 'Workspace Administrator',
    },
    {
      field: 'industry',
      value: researched.industry,
      evidence:
        'Amusement Whitewater designs and installs water rides and splash parks for resorts across the Gulf.',
      source_url: site,
      created_at: ago(41),
      created_by: 'Workspace Administrator',
    },
    {
      field: 'city',
      value: 'Dubai',
      evidence: 'Our design studio and workshop are in Al Quoz, Dubai.',
      source_url: site + '/contact',
      created_at: ago(41),
      created_by: 'Workspace Administrator',
    },
  ],
  contacts: [
    [
      'Rashid Al Mansoori',
      'Procurement Manager',
      'purchasing',
      'procurement@amusement-whitewater.example.com',
      '+971 4 555 0142',
      true,
    ],
    ['Leila Haddad', 'Marketing Assistant', 'marketing', '', '', true],
    ['Omar Nasser', 'Site operations', 'other', '', '', false],
    [
      'Sara Khan',
      'Marketing Manager',
      'marketing',
      'sara.k@amusement-whitewater.example.com',
      '',
      true,
    ],
  ].map(([name, role, role_category, email, phone, relevant], index) => ({
    id: index + 1,
    project_id: 2,
    lead_id: 8,
    name,
    role,
    role_category,
    email,
    phone,
    relevant,
    source_url: site + '/contact',
    evidence:
      'For supplier enquiries contact ' + name + ', ' + role + (email ? ', at ' + email : '') + '.',
    created_at: ago(41),
    created_by: 'Workspace Administrator',
  })),
  runs: [
    {
      id: 5,
      origin: 'qualification',
      lead_revision: 2,
      result_revision: 3,
      created_at: ago(41),
      created_by: 'Workspace Administrator',
      website: site,
      discovered: true,
      tried: ['amusement-whitewater.example.com'],
      pages: [site, site + '/contact', site + '/about'],
      applied: ['website', 'industry', 'city'],
      refused: [],
      notes: [
        'The contact email uses emirates.net.ae, a shared email provider, so it says nothing about the company’s own website.',
      ],
      contacts_added: 3,
      facts: [],
    },
  ],
  roles_sought: { categories: ['purchasing', 'marketing'], phrases: ['marketing assistant'] },
  // Where each company detail came from (fieldHistoryFixtures.ts).
  history: lead8History(site),
};
const emptyProfile = {
  citations: [],
  contacts: [],
  runs: [],
  roles_sought: { categories: [], phrases: [] },
};
const uploads = [
  {
    id: 2,
    project_id: 2,
    source_id: null,
    filename: 'Funded companies - scanned.pdf',
    size: 2_400_000,
    status: 'FAILED',
    characters: 0,
    words: 0,
    reason:
      'At least 40 characters of readable text are required. Scanned PDFs need OCR before upload.',
    created_at: ago(90),
    created_by: 'Workspace Administrator',
  },
  {
    id: 1,
    project_id: 2,
    source_id: 3,
    filename: 'Email_Templates.csv',
    size: 11_400,
    status: 'READ',
    characters: 9151,
    words: 1402,
    reason: '',
    created_at: '2026-09-17T08:00:00.000Z',
    created_by: 'Workspace Administrator',
  },
];
const graph = {
  version: 10,
  leads_evaluated: 23,
  decisions: { QUALIFIED: 6, NEEDS_REVIEW: 14, NOT_A_TARGET: 3 },
  rules: [
    ...rubric.criteria.map((text, index) => ({
      kind: 'criterion',
      text,
      meets: [18, 7, 11, 5][index],
      does_not_meet: [2, 3, 4, 6][index],
      unable: [3, 13, 8, 12][index],
    })),
    ...rubric.exclusions.map((text, index) => ({
      kind: 'exclusion',
      text,
      meets: [2, 1, 0, 0][index],
      does_not_meet: [17, 20, 21, 22][index],
      unable: [4, 2, 2, 1][index],
    })),
  ],
};
// Train AI in the harness proposes a small, visible change against published v10.
const proposal = {
  rubric: {
    ...rubric,
    criteria: [
      ...rubric.criteria.slice(0, 3),
      'Has received significant investment or funding in the last two years, or is actively hiring AI engineers for app development.',
    ],
    questions: [],
  },
  revision: 10,
};

// Fixture switches, read from the query string (or the hash) so the hash routes stay untouched:
// ?signed-out shows the sign-in page; ?many-projects fills the project library.
const flags = new URLSearchParams(location.search);
const signedOut = flags.has('signed-out') || location.hash === '#signed-out';
const library = flags.has('many-projects')
  ? [
      {
        ...project,
        id: 1,
        name: 'Sintertechnik',
        description:
          'Precision ceramics, hybrid bearings and engineering-led prospect research across Europe.',
        revision: 12,
        trained_revision: 12,
        active_version: 5,
        lead_count: 1211,
        source_count: 3,
        is_starter: true,
        preserved_lead_count: 1211,
        preserved_contact_count: 340,
      },
      project,
      {
        ...project,
        id: 3,
        name: 'Gulf Hospitality Leads for the 2027 Renovation Season',
        description:
          'Hotels and resorts across the GCC that are renovating or opening properties in the next two years, with procurement teams we can reach directly and a clear need for new digital guest services.',
        revision: 4,
        trained_revision: null,
        active_version: null,
        lead_count: 0,
        source_count: 1,
      },
    ]
  : [project];
const requestedRole = new URLSearchParams(location.search).get('role');
const harnessRole: Role = roles.includes(requestedRole as Role)
  ? (requestedRole as Role)
  : 'admin';
const people = {
  sales: { id: 5, username: 'omar', name: 'Omar Al Hashimi', role: 'sales' },
  researcher: { id: 4, username: 'dana', name: 'Dana Prakash', role: 'researcher' },
  admin: { id: 1, username: 'admin', name: 'Workspace Administrator', role: 'admin' },
} as const;
const signedInAs = {
  user: people[harnessRole],
  view_as: null as ViewAsTarget | null,
  csrf_token: 'harness',
  setup_required: false,
};

function assistantBrief(route: string): DayBrief {
  const person = signedInAs.view_as ?? signedInAs.user;
  const items: DayItem[] = [];
  function add(id: string, title: string, reason: string, path: string, count = 1) {
    const action = path.startsWith('leads/') ? 'Open' : 'Show';
    items.push({ id, title, reason, count, href: '#projects/2/' + path, action });
  }
  if (route.startsWith('/projects/2/')) {
    if (person.role === 'admin') {
      add(
        'waiting_for_sales',
        `${lead.name} needs a Sales person`,
        'Nobody in Sales has taken them.',
        'sales?tab=new&who=all',
      );
    }
    if (person.role !== 'sales') {
      add('replies', 'Answer 2 replies', 'People are waiting for an answer.', 'inbox', 2);
    }
    if (person.role === 'researcher') {
      add(
        'hand_over',
        `Review ${lead.name}'s reply`,
        'If they are interested, give them to Sales.',
        'leads/7/profile',
      );
      add('calls_due', 'Make 1 call', 'Due today or late.', 'calls');
      add(
        'review_check',
        `Decide on ${researched.name}`,
        'The check is finished and needs your decision.',
        'leads/8/profile',
      );
    } else if (person.role === 'sales') {
      add('overdue_call', `Call ${lead.name}`, 'This was booked for 09:00.', 'leads/7/profile');
      add(
        'take',
        `Take ${researched.name}`,
        'No Sales person has them yet.',
        'sales?tab=new&who=all',
      );
    } else {
      add(
        'no_person',
        'Assign 1 company',
        'Nobody is working on them.',
        'leads?assignee=none&lead_status=NEW',
      );
    }
  }
  return {
    person,
    today: day(0),
    top: items.slice(0, 3),
    more: items.slice(3),
    empty: items.length ? null : 'You are all caught up.',
  };
}

// ?chat=ready (default), locked, off, failing, slow, busy, limit, rate or status-error. The first conversation
// has older messages. A slow reply deliberately arrives even after the page has changed.
const chatMode = flags.get('chat') ?? 'ready';
const chatAnswer = '**Next step**\n\n- Check the company.\n- Review the evidence.';
let messageId = 0;
function chatMessage(author: 'person' | 'assistant', content: string, companyId?: number) {
  const company = companyId === 8 ? researched : lead;
  return {
    id: ++messageId,
    author,
    content,
    skill: 'start-my-day',
    tools: author === 'assistant' ? ['get_my_day'] : [],
    links: companyId
      ? [{ label: company.name, href: `#projects/2/leads/${company.id}/profile` }]
      : [],
    created_at: ago(0),
  };
}

function chatThread(project_id: number, title: string) {
  return {
    thread: {
      id: crypto.randomUUID(),
      project_id,
      title: title.slice(0, 60),
      created_at: ago(0),
      updated_at: ago(0),
    },
    messages: [] as ReturnType<typeof chatMessage>[],
  };
}

const conversations = Array.from({ length: 21 }, (_, i) => {
  const entry = chatThread(
    2,
    i ? `Which companies had calls due on ${day(-i)}?` : 'What should I do first?',
  );
  for (let j = i ? 0 : 25; j >= 0; j--) {
    entry.messages.push(
      chatMessage('person', j ? `What was due on ${day(-j)}?` : entry.thread.title),
      chatMessage('assistant', chatAnswer, 7),
    );
  }
  return entry;
});

async function assistantChat(route: string, method: string, init?: RequestInit) {
  const url = new URL(route, location.origin);
  const [, , projectId, , path, id] = url.pathname.split('/');
  const before = url.searchParams.get('before');
  const ready = chatMode !== 'locked' && chatMode !== 'off';
  if (path === 'status') {
    if (chatMode === 'status-error')
      return Response.json({ error: 'Could not load chat.' }, { status: 500 });
    return Response.json(
      harnessRole === 'admin' ? { ready, reason: ready ? null : chatMode } : { ready },
    );
  }
  const projectThreads = conversations.filter(
    ({ thread }) => thread.project_id === Number(projectId),
  );
  if (path === 'threads' && !id) {
    const start = before ? projectThreads.findIndex(({ thread }) => thread.id === before) + 1 : 0;
    const threads = projectThreads.slice(start, start + 20).map(({ thread }) => thread);
    return Response.json({
      threads,
      next_before: projectThreads.length > start + 20 ? threads.at(-1)!.id : null,
    });
  }
  const missing = () => Response.json({ error: 'Conversation not found.' }, { status: 404 });
  if (path === 'threads') {
    const entry = projectThreads.find(({ thread }) => thread.id === id);
    if (!entry) return missing();
    if (method === 'DELETE') {
      conversations.splice(conversations.indexOf(entry), 1);
      return Response.json({ ok: true });
    }
    const rows = entry.messages.filter((message) => !before || message.id < Number(before));
    const messages = rows.slice(-50);
    return Response.json({
      thread: entry.thread,
      messages,
      next_before: rows.length > 50 ? messages[0].id : null,
    });
  }
  if (!ready)
    return Response.json({ error: 'The assistant is not switched on yet.' }, { status: 409 });
  if (chatMode === 'busy')
    return Response.json({ error: 'Wait for the current answer.' }, { status: 409 });
  if (chatMode === 'limit')
    return Response.json(
      { error: "The assistant has reached this month's limit." },
      { status: 409 },
    );
  if (chatMode === 'rate')
    return Response.json({ error: 'Too many messages. Try again later.' }, { status: 429 });
  await new Promise((resolve) => setTimeout(resolve, chatMode === 'slow' ? 5000 : 500));
  if (chatMode === 'failing') {
    const error = 'The assistant could not answer. Your message was not lost. Try again.';
    return Response.json(harnessRole === 'admin' ? { error, kind: 'network' } : { error }, {
      status: 502,
    });
  }
  const { thread_id, text, context } = JSON.parse(String(init?.body));
  const entry = thread_id
    ? conversations.find(
        ({ thread }) => thread.project_id === Number(projectId) && thread.id === thread_id,
      )
    : chatThread(Number(projectId), text);
  if (!entry) return missing();
  if (thread_id) conversations.splice(conversations.indexOf(entry), 1);
  conversations.unshift(entry);
  const person = chatMessage('person', text);
  const message = chatMessage(
    'assistant',
    chatAnswer,
    projectId === '2' ? (context.company_id ?? 7) : undefined,
  );
  entry.messages.push(person, message);
  return Response.json({ thread_id: entry.thread.id, message });
}

const routes: Array<[RegExp, (route: string) => unknown]> = [
  [/^\/projects\/\d+\/assistant\/brief(\?.*)?$/, assistantBrief],
  [
    /^\/users(?:\?include_removed=1)?$/,
    () =>
      Object.values(people).map((user) => ({
        ...user,
        status: 'active',
        project_ids: [2],
        email: null,
        last_seen_at: null,
        link_pending: false,
        link_delivered: null,
      })),
  ],
  [/^\/projects\/2\/signals\?/, signalsFixture],
  [/^\/projects\/2\/signals\/queries$/, () => sourceQueriesFixture],
  // The training library's copies and reads; ?library-copies swaps in the duplicated library.
  ...libraryRoutes({ project, sources, versions, uploads }),
  ...shellRoutes,
  ...settingsRoutes,
  ...extensionRoutes,
  ...analysisRoutes,
  [
    /^\/auth\/me$/,
    () => (signedOut ? { user: null, csrf_token: '', setup_required: false } : signedInAs),
  ],
  [/^\/projects$/, () => library],
  [
    /^\/projects\/\d+\/deletion-summary$/,
    (route) => ({
      project_id: Number(route.split('/')[2]),
      name: library.find((p) => p.id === Number(route.split('/')[2]))?.name || project.name,
      counts: {
        leads: 1211,
        archived_leads: 12,
        sources: 3,
        training_versions: 5,
        runs: 842,
        emails: 120,
        calls: 30,
        comments: 12,
        campaigns: 2,
        sequences: 1,
        queued_sequences: 40,
        contacts: 15,
        members: 2,
        incoming_messages: 50,
      },
      mailbox: true,
    }),
  ],
  [/^\/projects\/2$/, () => ({ ...project, sources, versions })],
  [/^\/projects\/2\/activity$/, () => activity],
  [/^\/projects\/2\/leads\/7$/, () => lead],
  [/^\/projects\/2\/leads\/8$/, () => researched],
  [/^\/projects\/2\/leads\/7\/research-profile$/, () => emptyProfile],
  [/^\/projects\/2\/leads\/8\/research-profile$/, () => researchProfile],
  [/^\/projects\/2\/leads\/8\/contacts$/, () => researchProfile.contacts],
  // Lead 9: imported values replaced by what research verified (fieldHistoryFixtures.ts).
  ...fieldHistoryRoutes(researched, researchProfile),
  [/^\/projects\/2\/training\/uploads$/, () => uploads],
  [/^\/projects\/2\/training\/graph$/, () => graph],
  [
    /^\/projects\/2\/training\/versions\/10$/,
    () => ({
      version: 10,
      created_at: ago(60),
      created_by: 'Workspace Administrator',
      snapshot: { project, rubric, sources },
    }),
  ],
  [/^\/projects\/2\/leads(\?.*)?$/, (route) => leadsPage(route, lead)],
  [/^\/projects\/2\/lead-facets$/, () => leadFacets],
  [/^\/notifications/, () => ({ items: [], unread: 0 })],
  // The Training library's "Add criteria document" choices (server/criteria-templates.ts).
  [
    /^\/criteria-templates$/,
    () => [
      {
        id: 'ai-app-development',
        title: 'AI engineers for app development',
        summary:
          'We are looking for companies that build software applications with AI in them, or are about to, and therefore employ or need AI engineers.',
      },
      {
        id: 'marketing-assistant',
        title: 'Marketing assistant',
        summary:
          'We are looking for small and mid-sized companies with an active marketing function that is thinly staffed.',
      },
      {
        id: 'event-participants',
        title: 'Event participants',
        summary:
          'We are looking for companies taking part in a named event whose business matches what the client offers.',
      },
      {
        id: 'funded-companies',
        title: 'Companies that have received significant investment',
        summary:
          'We are looking for companies that have recently raised significant investment, because new funding comes with plans to hire, build and buy.',
      },
      {
        id: 'criteria-template',
        title: 'Blank template',
        summary: 'Every section with prompts, for a category that has no document yet.',
      },
    ],
  ],
  // Lists the covered screens load alongside their main data. A missing one fails the
  // whole screen load, which is exactly what the 404 default is there to make visible.
  [/^\/projects\/2\/training\/analyses$/, () => []],
  [/^\/projects\/2\/assignees$/, () => harnessAssignees],
  [/^\/projects\/2\/no-person-yet$/, () => ({ leads: [], count: 0 })],
  [/^\/projects\/2\/calls(\?.*)?$/, () => callQueue],
  // The email composer, campaign picker, archive tools and funnels page (see emailFixtures.ts).
  ...emailRoutes(lead),
];

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, location.origin).pathname + new URL(url, location.origin).search;
  if (!path.startsWith('/api/')) return realFetch(input, init);
  const route = path.slice('/api'.length);
  const method = (init?.method || 'GET').toUpperCase();
  const match = routes.find(([pattern]) => pattern.test(route));
  const headers = { 'Content-Type': 'application/json' };
  if (/^\/projects\/\d+\/assistant\/(status|threads|messages)\b/.test(route))
    return assistantChat(route, method, init);
  if (route === '/admin/view-as' && (method === 'POST' || method === 'DELETE')) {
    const id = method === 'POST' ? JSON.parse(String(init?.body)).account_id : null;
    const person = [people.researcher, people.sales].find((user) => user.id === id);
    signedInAs.view_as = person ? { ...person, project_ids: [2] } : null;
    return new Response(JSON.stringify({ view_as: signedInAs.view_as }), { headers });
  }
  if (
    method === 'GET' &&
    route.startsWith('/projects/2/signals?') &&
    new URLSearchParams(location.search).get('signals') === 'error'
  )
    return new Response(JSON.stringify({ error: 'Signals could not be loaded.' }), {
      status: 500,
      headers,
    });
  if (method === 'POST' && route === '/projects/2/signals/1/accept')
    return new Response(JSON.stringify({ lead_id: 7 }), { status: 200, headers });
  if (method === 'POST' && /^\/projects\/2\/training\/analyze$/.test(route))
    return new Response(JSON.stringify(proposal), { status: 200, headers });
  if (method === 'POST' && route === '/auth/login')
    return new Response(JSON.stringify(signedInAs), { status: 200, headers });
  if (method === 'DELETE' && /^\/projects\/\d+$/.test(route)) {
    const id = Number(route.split('/')[2]);
    return new Response(
      JSON.stringify({
        deleted: true,
        name: library.find((p) => p.id === id)?.name || project.name,
        snapshot: 'backups/before-delete-project-' + id + '-20260926T101500123Z.db',
        removed: {},
      }),
      { status: 200, headers },
    );
  }
  const imported = await importWrite(method, route, init);
  if (imported) return imported;
  const analysed = await analysisWrite(method, route, init);
  if (analysed) return analysed;
  if (method !== 'GET') {
    const write = [...settingsWrites, ...emailWrites].find(
      ([verb, pattern]) => verb === method && pattern.test(route),
    );
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    return new Response(JSON.stringify(write ? write[2](body) : {}), { status: 200, headers });
  }
  // A missing fixture answers like a missing route, so the screen shows its own error instead
  // of receiving the wrong shape and taking the whole app down.
  if (!match)
    return new Response(JSON.stringify({ error: 'No harness fixture for ' + route }), {
      status: 404,
      headers,
    });
  return new Response(JSON.stringify(match[1](route)), { status: 200, headers });
};

// The app reads the route from the hash; default to the project overview.
if (!location.hash) location.hash = '#projects/2/overview';
installExtensionFixture();
await import('../main');

export {};
