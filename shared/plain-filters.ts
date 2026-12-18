import {
  calendarDayInTimeZone,
  facetParams,
  parseFacetParams,
  parseTimeZone,
  UTC_TIME_ZONE,
} from './lead-filters';
import { stageLabels } from './stages';
import type { Role } from './roles';

import { DEFAULT_IMT_CHANNELS } from './campaigns';
type Rule = [key: string, value: string, label: string];
const rules = new Map<string, Rule>();
function add(phrases: string, key: string, value: string, label: string) {
  for (const phrase of phrases.split('|')) rules.set(phrase.toLowerCase(), [key, value, label]);
}
for (const [stage, label] of Object.entries(stageLabels))
  add(label, 'lead_status', stage, 'Stage: ' + label);
add('proposals|offers', 'lead_status', 'PROPOSAL', 'Stage: Proposal');
add('calls booked|booked calls', 'lead_status', 'CALL_BOOKED', 'Stage: Call booked');
add('not fit', 'lead_status', 'NOT_A_FIT', 'Stage: Not a fit');
add('my|mine|assigned to me|owned by me', 'assignee', 'me', 'Owner: me');
add('no owner|unassigned|not assigned', 'assignee', 'none', 'Owner: none');
add('added by me|created by me', 'creator', 'me', 'Added by: me');
add('campaign forms|campaign form', 'creator', 'campaign', 'Added by: campaign');
add(
  'no email|no emails|without email|without an email|no email address|missing email address|missing email|email address missing|email missing|without an email address',
  'contact_email',
  'missing',
  'Email: none',
);
add(
  'with email|with an email|has email|email address present|email present|with email address|with an email address',
  'contact_email',
  'present',
  'Email: present',
);
add('not contacted|not emailed', 'email_status', 'NOT_CONTACTED', 'Email: none sent');
add('interested', 'email_status', 'INTERESTED', 'Email: interested');
add('unsubscribed', 'email_status', 'UNSUBSCRIBED', 'Email: unsubscribed');
add('not researched|unresearched', 'research', 'NOT_RESEARCHED', 'Research: not started');
add('researched', 'research', 'RESEARCHED', 'Research: done');
add('missing details', 'research', 'MISSING_DETAILS', 'Research: missing details');
add('no website|without a website|without website', 'research', 'NO_WEBSITE', 'Website: none');
add('needs review|need review', 'qualification', 'NEEDS_REVIEW', 'Check: needs review');
add('no calls yet|no calls|no call yet', 'call', 'NONE', 'Calls: none');
add(
  'overdue callbacks|overdue calls|overdue call|calls overdue|late calls',
  'overdue',
  'calls',
  'Calls: overdue',
);
for (const source of ['LinkedIn', ...DEFAULT_IMT_CHANNELS])
  add('from ' + source + '|' + source, 'channel', source, 'Channel: ' + source);
for (const phrase of [
  'today',
  'yesterday',
  'this week',
  'last week',
  'this month',
  'last 7 days',
  'last 30 days',
])
  add(phrase, 'added', phrase, 'Added: ' + phrase);

const regions = new Intl.DisplayNames('en', { type: 'region' });
for (const code of 'AE AR AT AU BD BE BH BR CA CH CL CN CO CZ DE DK EG ES FI FR GB GR HK HU ID IE IL IN IT JP KE KR KW LK MX MY NG NL NO NZ OM PH PK PL PT QA RO SA SE SG TH TR UA US VN ZA'.split(
  ' ',
)) {
  const country = regions.of(code)!;
  add(country, 'country', country, 'Country: ' + country);
}
for (const [aliases, country] of Object.entries({
  'uae|u a e': 'United Arab Emirates',
  'us|usa|u s a': 'United States',
  'uk|u k': 'United Kingdom',
  ksa: 'Saudi Arabia',
}))
  add(aliases, 'country', country, 'Country: ' + country);

const filler = new Set(
  'show list find give me please all the a companies company leads lead in from with and or added'.split(
    ' ',
  ),
);

export function parsePlainFilters(
  input: string,
  now = Date.now(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  role?: Role,
) {
  const tz = parseTimeZone(zone) ?? UTC_TIME_ZONE;
  const words = input.match(/[\p{L}\p{N}]+/gu) ?? [];
  const chips = new Set<string>();
  const unknown: string[] = [];
  const params = new URLSearchParams();
  let period = '';
  function dates(value: string) {
    const date = (offset: number) => calendarDayInTimeZone(now, tz, offset);
    const today = date(0);
    const monday = -((new Date(today).getUTCDay() + 6) % 7);
    const entered =
      params.getAll('lead_status').some((stage) => stage !== 'NEW') && !/\badded\b/i.test(input);
    if (!entered && ['today', 'last 7 days', 'last 30 days'].includes(value)) {
      params.set('added', value === 'today' ? 'TODAY' : value === 'last 7 days' ? '7D' : '30D');
      return;
    }
    const offsets: Record<string, number> = {
      yesterday: -1,
      'last week': monday - 7,
      'this week': monday,
      'last 7 days': -6,
      'last 30 days': -29,
    };
    const prefix = entered ? 'entered' : 'added';
    if (entered) {
      chips.delete('Added: ' + value);
      chips.add('Entered stage: ' + value);
    } else params.set('added', 'CUSTOM');
    params.set(
      prefix + '_from',
      value === 'this month' ? today.slice(0, 7) + '-01' : date(offsets[value] ?? 0),
    );
    params.set(
      prefix + '_to',
      date(value === 'yesterday' ? -1 : value === 'last week' ? monday - 1 : 0),
    );
  }
  for (let i = 0; i < words.length;) {
    let match: Rule | undefined;
    let size = Math.min(4, words.length - i);
    for (; size > 0; size--) {
      match = rules.get(
        words
          .slice(i, i + size)
          .join(' ')
          .toLowerCase(),
      );
      if (match) break;
    }
    if (!match) {
      if (!filler.has(words[i].toLowerCase())) unknown.push(words[i]);
      i++;
      continue;
    }
    const [key, value, label] = match;
    if (!chips.has(label)) {
      if (key === 'added' && period) unknown.push(...words.slice(i, i + size));
      else {
        chips.add(label);
        if (key === 'added') period = value;
        else params.append(key, value);
      }
    }
    i += size;
  }
  if (role === 'sales' && chips.delete('Owner: me')) chips.add('Sales owner: me');
  if (period) dates(period);
  if (period || params.has('overdue')) params.set('tz', tz.raw);
  const facets = parseFacetParams(params.toString());
  const query = new URLSearchParams(facetParams(facets));
  return { facets, query: query.toString(), chips: [...chips], unknown };
}
