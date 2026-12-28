// Handwritten model responses shared by the offline renderer and live validation tests.
import {
  internalStory,
  type FlowMessage,
  type FlowScreen,
  type StoryType,
} from '../shared/flow-kit';

const row = (label: string, value: string, note = '', icon = 'detail') => ({
  label,
  value,
  note,
  icon,
});

function response(
  type: StoryType,
  basis: string,
  story: string,
  customer: string[],
  narration: string[],
  advisor: string[],
  title: string,
  rows: ReturnType<typeof row>[],
  next: string,
  slots:
    | FlowScreen
    | {
        screen?: never;
        channel: string;
        ask: string;
        sample: string;
        attachments: FlowMessage['attachments'];
        siteRule: string;
      },
) {
  const owner = internalStory(type);
  return {
    type,
    raw: {
      basis,
      day: '',
      time: owner ? '08:20' : '22:20',
      plainFact: '',
      nextDay: 'Next morning',
      nextTime: type === 1 ? '11:00 AM' : '',
      staffRole:
        type === 1 ? 'Receptionist' : type === 2 ? 'Operations coordinator' : 'Coordinator',
      siteLine: '',
      customerScene:
        (owner
          ? 'Owner at a desk in morning light'
          : type === 3 || type === 4
            ? 'Parent at home by a reading lamp in the evening'
            : 'Customer at a table in soft evening light') +
        ', age 35, in a plain cotton shirt, glancing at the phone.',
      advisorScene:
        'Staff member, age 38, in a navy shirt at a desk, reading a tablet in daylight.',
      story,
      customer,
      narration,
      advisor,
      title,
      rows,
      next,
      ...('channel' in slots ? slots : { screen: slots }),
    },
  };
}

export const exampleAnswers = [
  response(
    1,
    'appointment',
    'The assistant asks when two adults would prefer an appointment for dental care.',
    ['Two adults need a dental care appointment.', 'What details should I send?'],
    ['This demo assistant asks about timing', 'so reception can check availability.'],
    ['Two adults prefer a morning appointment.', 'I’ll check availability.'],
    'Appointment enquiry',
    [
      row('Visit for', 'Two adults'),
      row('Preferred time', 'Morning', 'Availability pending', 'pending'),
    ],
    'Check availability',
    {
      channel: 'WhatsApp',
      ask: 'What time of day would suit you?',
      sample: 'Morning, please.',
      attachments: [],
      siteRule: '',
    },
  ),
  response(
    2,
    'freight',
    'The owner combines a freight request and delivery preference to compare air and sea.',
    ['We have a freight enquiry.', 'Should we compare air and sea freight?'],
    ['This demo shows how flexible delivery lets', 'your team consider both air and sea freight.'],
    ['Two pallets, flexible delivery.', 'I’ll compare air and sea freight.'],
    'Freight options',
    [row('Load', 'Two pallets'), row('Timing', 'Flexible delivery')],
    'Compare air and sea freight',
    {
      items: [
        { source: 'Email', detail: 'Freight quotation request' },
        { source: 'Web form', detail: 'Two pallets' },
        { source: 'Spreadsheet row', detail: 'Air and sea options' },
        { source: 'Message', detail: 'Flexible delivery' },
      ],
    },
  ),
  response(
    3,
    'parent workshops',
    'A parent explores parent workshops and submits a preferred time through the form.',
    ['I’d like to join a parent workshop.', 'Can I choose a time?'],
    ['This demo pairs the workshop and time', 'so your team can check the schedule.'],
    ['They’d prefer a morning parent workshop.', 'I’ll check the schedule.'],
    'Workshop enquiry',
    [
      row('Interest', 'Parent workshop'),
      row('Preferred time', 'Morning', 'Schedule pending', 'pending'),
    ],
    'Check the schedule',
    {
      headline: 'Every child is special, and we’re here to help',
      services: [
        'Speech and language therapy',
        'Occupational therapy',
        'Parent Workshops & Support Programme',
      ],
      enquiry: 'I’d like to join a parent workshop.',
      preference: 'Morning',
    },
  ),
  response(
    4,
    'Book a Tour',
    'A parent uses Book a Tour to ask whether Elementary faculty can join a visit.',
    ['We’d like to visit the school.', 'Could we meet the teachers too?'],
    ['This demo connects two choices', 'so your team can check who can join.'],
    ['An Elementary tour and a request', 'to meet faculty. I’ll check who’s available.'],
    'Tour request',
    [
      row('Visit', 'Elementary tour'),
      row('Request', 'Meet faculty', 'Participation pending', 'pending'),
    ],
    'Check who’s available',
    {
      task: 'Book a Tour',
      steps: [
        { label: 'School level', choice: 'Elementary tour' },
        { label: 'Visit', choice: 'Meet faculty' },
        { label: 'Review', choice: 'Submit tour request' },
      ],
    },
  ),
  response(
    5,
    'network roll-out',
    'A buyer searches for network roll-out and asks what plans to send for two sites.',
    ['We’re planning a network roll-out.', 'What should we send for a quote?'],
    [
      'This demo shows how a buyer searching for network roll-out',
      'can ask which plans to send for two sites.',
    ],
    ['A network roll-out for two sites.', 'I’ll check which plans we need.'],
    'Plans for a quote',
    [
      row('Project', 'Network roll-out'),
      row('Scope', 'Two sites', 'Which plans do you need?', 'pending'),
    ],
    'Check which plans we need',
    {
      offer: 'network roll-out',
      area: '',
      enquiry: 'Network roll-out for two sites. Which plans do you need?',
    },
  ),
  response(
    6,
    'Lettings',
    'A sample Lettings post gives a tenant a listing reference to ask about a viewing.',
    ['I’d like to see this rental.', 'Which agent handles the listing?'],
    ['This demo links a post to a message', 'so your team can check the agent.'],
    ['A viewing for listing L24.', 'I’ll check which agent handles it.'],
    'Lettings enquiry',
    [row('Request', 'Viewing'), row('Reference', 'Listing L24')],
    'Check which agent handles it',
    {
      offer: 'Lettings',
      headline: 'The agent who holds a listing is the one to call',
      reference: 'Listing L24',
      message: 'Which agent handles a viewing for listing L24?',
    },
  ),
  response(
    7,
    'contract staffing',
    'The owner reviews contract staffing tasks and asks which checks remain.',
    ['What’s ready for contract staffing?', 'What still needs checking?'],
    [
      'This demo puts timesheets and contracts together',
      'so your team can compare recorded hours with agreed hours.',
    ],
    ['Timesheets collected, contracts filed.', 'I’ll check the hours against the contracts.'],
    'Staffing summary',
    [row('Complete', 'Timesheets collected'), row('Complete', 'Contracts filed')],
    'Check the hours against the contracts',
    {
      tasks: ['Shortlist filed', 'Certificates checked', 'Timesheets collected', 'Contracts filed'],
    },
  ),
  response(
    8,
    'waterproofing',
    'The owner checks who is comparing milestones with the timeline on a waterproofing project.',
    ['I’m reviewing the waterproofing plan.', 'Who’s checking the milestones?'],
    ['This demo shows the project board', 'and who can check the milestones.'],
    ['I have the draft timeline.', 'I’ll check the milestone dates against it.'],
    'Waterproofing plan',
    [
      row('To do', 'Milestones', 'Coordinator · This week', 'pending'),
      row('In progress', 'Draft timeline', 'Team lead · Today'),
      row('Done', 'Enquiry filed', 'Assistant · Yesterday'),
    ],
    'Check the milestone dates against the draft timeline',
    {
      updates: [
        { source: 'Message', task: 'Check milestones', owner: 'Coordinator', date: 'This week' },
        { source: 'Email', task: 'Draft timeline', owner: 'Team lead', date: 'Today' },
        { source: 'Message', task: 'Enquiry filed', owner: 'Assistant', date: 'Yesterday' },
      ],
    },
  ),
];
