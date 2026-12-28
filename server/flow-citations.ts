import tlds from 'tlds' with { type: 'json' };
import { internalStory, type FlowScript } from '../shared/flow-kit';
import {
  couldHideTime,
  maskedTimeClause,
  maskPhoneNeighbours,
  phoneCue,
  maskedStatistic,
  maskStatistics,
  trailingHour,
  wholeAddress,
  wholeNumber,
} from './flow-numbers';
import { limiting, subjects } from './flow-restrictions';

const suffixes = new Set([...tlds, 'test', 'example', 'invalid', 'localhost']);
type Screen = (
  text: string,
  redact: (
    original: string,
    offset: number,
    normalized: string,
    phone: boolean,
    context: { layout: string; street: boolean },
  ) => string,
  field?: 'flow_blocks',
) => string;
export type HiddenLimit = (reason: 'restriction' | 'time') => void;

// Screen each complete source before extracting facts or building batches.
export function maskDetails(text: string, screen: Screen, onHiddenLimit?: HiddenLimit) {
  return screenDetails(text, screen, onHiddenLimit).text;
}

export function screenDetails(
  text: string,
  screen: Screen,
  onHiddenLimit?: HiddenLimit,
  labels: string[] = [],
  missingHtml = false,
) {
  function redact(original: string, normalized = original, address = false) {
    if (onHiddenLimit) {
      if (limiting(original)) onHiddenLimit('restriction');
      if (couldHideTime(normalized, address)) onHiddenLimit('time');
    }
    // Retain the presence of digits in a masked link or private note
    // until the whole clause has been checked. Never expose the marker.
    if (/\p{Nd}/u.test(normalized))
      return !/\p{L}/u.test(normalized) || wholeNumber.test(normalized)
        ? '[phone]'
        : '[masked-number]';
    return '[redacted]';
  }
  const screened = maskStatistics(
    screen(
      text,
      (original, offset, normalized, phone, { layout, street }) => {
        if (street) {
          if (limiting(normalized)) onHiddenLimit?.('restriction');
          if (
            /\d[:∶h]\d|\d ?[ap]\.?m\b|\b(?:suite|by|at|from|to|until|closes?) (?:[01]\d|2[0-3])[0-5]\d\b/i.test(
              normalized,
            )
          )
            onHiddenLimit?.('time');
          // A single line can hold both the address and the only contact
          // cue for a staff name in the preceding block.
          if (/@|\[(?:tel|phone|contact|mailto)\]|(?:\d[ +()-]*){7}/i.test(normalized))
            return '[email][redacted]';
          return '[redacted]';
        }
        if (maskedStatistic(normalized, layout, offset, original.length)) return '[count]';
        if (!phone) {
          const mask = redact(original, normalized, wholeAddress.test(normalized));
          // Keep the reason for a redaction until the card has been identified.
          return /@|mailto:/i.test(normalized) ? '[email]' + mask : mask;
        }
        if (trailingHour(normalized)) onHiddenLimit?.('time');
        if (limiting(original)) onHiddenLimit?.('restriction');
        return '[phone]';
      },
      'flow_blocks',
    ).replaceAll('[hidden phone]', () => {
      onHiddenLimit?.('restriction');
      return '[phone]';
    }),
  );
  if (onHiddenLimit && maskedTimeClause(screened)) onHiddenLimit('time');
  const withoutLinks = screened.replace(
    /(?:https?:\/\/|www\.)\S+|[^\s@]{0,128}@\S*|\b([\w-]+(?:\.[\w-]+)*)\.([a-z]{2,})\b((?:[/?#]|:\d)\S*)?/giu,
    (match, host, suffix, path, offset) => {
      // .new and .no can also start sentences after a joined heading.
      // An explicit link cue, path or compound host still wins.
      if (
        suffix &&
        !path &&
        !host.includes('.') &&
        (!suffixes.has(suffix.toLowerCase()) ||
          (/^(New|No)$/.test(suffix) &&
            /^\p{Lu}/u.test(host) &&
            /^\s+(?!for\b)\p{L}/iu.test(screened.slice(offset + match.length)) &&
            /(?:^|[.!?\n])\s*$/.test(screened.slice(0, offset))))
      )
        return match;
      return (match.includes('@') ? '[email]' : '') + redact(match);
    },
  );
  // Keep line boundaries until the preceding context of every mask has
  // been checked. Names and addresses may span a folded line break.
  const masked = withoutLinks.replace(
    /\b(?:Clinic\s\d+,\s)?(?:\p{Lu}[\p{L}'’-]+\s){1,3}(?:Street|Tower|Mall)\b|\b(?:(?:First|Second|Ground|\d+\w*)\sFloor|Suite\s\d+|Building\s\d+|P\.?O\.?\sBox\s\d+)\b/gu,
    (match) => redact(match, match, true),
  );
  if (onHiddenLimit && masked !== screened && maskedTimeClause(masked)) onHiddenLimit('time');
  const numbers = maskPhoneNeighbours(masked, (number) => {
    if (onHiddenLimit && couldHideTime(number)) onHiddenLimit('time');
  });
  // Testimonials can name both staff and the reviewer without any contact link.
  const reviewers: string[] = [];
  // Review widgets also use a comment, avatar initial, byline and date in
  // four adjacent blocks. The comment itself can identify several people.
  const withoutReviews = numbers.replace(
    /(?:^|(?<=[\n\t]))[^\n\t]+[\n\t]\p{L}[\n\t]([^\n\t]{2,80})[\n\t](?:\d{1,2}|\[phone\]) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\p{L}* (?:\d{4}|\[phone\])\b/giu,
    (_, author: string) => {
      reviewers.push(author.trim());
      return '[name]';
    },
  );
  const reviewed = withoutReviews.replace(
    /(?:[“"])([^”"]{1,1600})[”"]\s*([\p{L}\p{M} .’'-]{2,80})\s*·\s*(?=(?:excerpt from a )?(?:google )?review\b)/giu,
    (_, comment: string, author: string) => {
      reviewers.push(author.trim());
      const body = comment.replace(/^([\p{Lu}][\p{L}'’-]+)(?= and the team\b)/u, (name) => {
        reviewers.push(name);
        return '[name]';
      });
      return '“' + body + '” [name] · ';
    },
  );
  const { value, cards, staffNames } = screenCards(reviewed, labels, redact, missingHtml);
  staffNames.push(...reviewers);
  if (
    onHiddenLimit &&
    cards.size &&
    value.includes('[name]') &&
    limiting(numbers) &&
    !limiting(value)
  )
    onHiddenLimit('restriction');
  const final = value
    .replace(/\[email\](?=\[(?:redacted|masked-number)\])/gi, '')
    .replace(/\[(?:email|mailto|contact)\]/gi, '[redacted]')
    .replace(/\[tel\]/gi, '[phone]');
  if (onHiddenLimit && final !== masked && maskedTimeClause(final)) onHiddenLimit('time');
  return {
    cards,
    staffNames,
    text: final
      .replace(/[\n\t]/g, ' ')
      .replaceAll('[count]', '[redacted]')
      .replace(/(\[phone\])(\p{Pd})(?=\d{1,2}(?::\d{2}| ?[ap]\.?m\b))/giu, '$1 $2 ')
      .replaceAll('[masked-number]', '[redacted]'),
  };
}

const cardSize = 6;
// Titles and explicit staff references also identify a person without a
// directory. They do not turn surrounding About copy into a contact card.
const staffCue = /\b(?:(?:dr|mr|mrs|ms|prof)\.|ask for|therapist|(?:head|director) of)\s/iu;
const cardCue =
  /\[(?:phone|email|mailto|tel|contact)\]|(?<![\p{L}\p{M}])(?:mail|message|envelope|chat|direct|e[‐‑-]?mails?|mailto|ext(?:n|ensions?)?|contact(?:s|ez)?|enquir(?:y|ies)|inquir(?:y|ies)|courriel|messagerie|portable|renseignements|télécopie|t[eé]l[eé]fono|m[oó]vil|correo|contacto|consultas|extensi[oó]n|kontakt|mobil|durchwahl|anfragen|contatto|cellulare|interno|contato|celular|ramal|البريد|بريد|الهاتف|الجوال|مباشر|فاكس|تحويلة|للتواصل|اتصل|للاستفسارات|ईमेल|फ़ोन|फोन|मोबाइल|संपर्क|फैक्स|एक्सटेंशन)(?![\p{L}\p{M}])|電話|电话|連絡|联系|邮箱|メール|内線/iu;

// Directory and product exceptions apply only to isolated staff references outside a card.
const directoryLabel =
  /Parts Sales|Customer Service|Front Desk|Guest Services?|Duty Manager|Lumberyard Manager|Tech(?:nical)? Support|After Hours|Call Cent(?:re|er)|Maxi Taxi|Police Secours(?: Pour)?|SAMU Aide|Pompiers En|(?:Phone|(?:Trade )?Licence|CR) No|WhatsApp TRN|Send HELP|(?:\p{L}+ )?Customer Care Number|Complain Number|(?:Balance|Plan Validity|Offers) Check Code|Check \p{L}+ Unlimited Packs|IVR \p{L}+|\p{L}+ UK/u;
const roles =
  /(?:Senior|Junior|Regional|General|Business Development|Customer|Technical|IT|Human|Public|Account|Sales|Marketing|Operations|Finance|Support|Service|Office|Managing|Assistant|Executive|Product|Project|Branch|Area|Team|Department|Head(?= of\b)|Manager|President|Director|Coordinator|Specialist|Engineer|Supervisor|Representative|Consultant|Officer|Resources|Relations|Reception|Administration|Billing|Accounts|CEO|CFO|CTO|COO|VP|Staff|Therapist|Speech|Language|Therapy|Services|Parts|Care|Desk|Maintenance|Staffing|Recruitment|Workshop|Development|Business|Owner|Chief|Vice|Partner|Founder|Principal|Administrator|Agent|HR)/;
const headings =
  /Who To Call|Useful Numbers|Contact Us|About Us|Get In Touch|About|FAQ|Reviews|Frequently Asked Questions|Privacy Policy|Early Years|Just Listed|Book Now|Appointment|View All|(?:Opening|Business|Office|Working) Hours|(?:At|For|In|Please|Our|Us|Who|Why|What|How|I|Before|You|Every|All|Without|Start|Send|Book|Call|Ring|Dial|Name|Price(?= [A-Z]{3} \d)|Booking|Location|Sector|Headquarters|AM|PM|Phone|Mobile|Direct|Fax|Tel|E-?mail|WhatsApp|Contact|Extn?|Extension|Enquiries|Inquiries)/;
const businessLabel =
  /Process Outsourcing|Solar Energy|Facts|Company|Group|Safety|School|Portal|Workshops|Programme|Online|Zone|Management|Industry|Repairs?|Coating|Construction|Design|Insurance|Claims?|Intake|Warranty|Brands|Policy|Terms|Fleet|Breakdown|Body Work|Industrial|St(?=,)|Chasing/;
const familiarPlaces =
  /Al Quoz|San Diego|San Jose|Las Vegas|New York(?: City)?|Los Angeles|San Francisco|Abu Dhabi|Dubai Marina|United Arab Emirates|United Kingdom|Saudi Arabia|New Delhi|Hong Kong|South Africa/;
const products =
  /Land Cruiser|Range Rover|(?:BMW|Audi|Mercedes-Benz|Ford|Toyota|Samsung|Apple|Google|Microsoft) [\p{L}\d-]+(?: Pro| Plus| Max)?/u;
// Only initials can carry a period. Never consume a deadline boundary.
const staffName =
  /(?<![\p{L}\p{M}\d])\p{Lu}(?:\.|[\p{L}\p{M}'’-]*),?(?: +(?:de |da |del |van |von |al )?\p{Lu}(?:\.|[\p{L}\p{M}'’-]+)(?![\p{L}\p{M}\d]))+/gu;

// Only exact labels can interrupt a run inside a card. In particular, never
// accept an arbitrary word next to a brand, role, country or directory label.
const departments =
  /Front|Guest|Duty|Lumberyard|Tech|Centre|Center|Help|Main|Reservations?|Housekeeping|Concierge|Room|Security|Spa|Restaurant|Switchboard|Pool|Flowers|Bakery|Hospital|Assistance|Admissions|Dental|Clinic|Repairs?|Insurance|Claims?|Intake|Management|Compliance|Contract|Staffing|Lettings|Construction|Engineering|Administration|Admin|Insurer|Dispatch|Shipping|Orders|Payments|Accounting|Scheduling|Technician|Operator|Receptionist|Head|Dept|Development|مدير|مديرة|المبيعات|مبيعات|خدمة|العملاء|الدعم|الفني|الاستقبال/;
const calendar =
  /Mon(?:days?)?|Tue(?:s|sdays?)?|Wed(?:nesdays?)?|Thu(?:r|rs|rsdays?)?|Fri(?:days?)?|Sat(?:urdays?)?|Sun(?:days?)?|Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|[ap]\.m\.?/;
const cardPlaces =
  /United States|Dubai|Sharjah|Riyadh|Jeddah|London|Paris|Berlin|Mumbai|Delhi|Singapore|Sydney|India|Australia|Canada|France|Germany|UK|USA|UAE/;
const directory =
  /Who To Call|Useful Numbers|Directory|Here to help|Get In Touch|Contact Us|Reach Us|Find Us|Write|Chat|Visits?|Reach|Ask|Text|SMS(?:es)?|WhatsApping|Hotlines|Helplines|Contacting|Callback|Assistance|Complain|Numbers?|Book|Bookings?|Appointments?|Requests?|Submit|Apply|Use|Locations?|Address|Directions|Timings|Opening|Working|Hours|Hrs|Daily|Open|Closes?|Closed|Days|After Hours|No(?=\.)|T(?=:)|Toll-free|IVR|Police|Ambulance|Urgences|Urgency|Emergency|SAMU|Pompiers|Secours|Numéros d’urgence|Pour|En cas d’urgence|Contactez-nous|إسعاف|सहायता|救急/;
const contactHeadings =
  /(?:Google|Bing)(?= · \d{4}-)|Tours?|Campus|School|Portal|Online|Form|Submissions?|Window|Listings|Press|Option|Ringing|Phoning|Texting|Reaching|Complaints|Supporting|Webchat|Group|Customers|Call Back|Drop us a line|Get a quote|Complete the form|More information|Cab|Taxi|Maxi Taxi|Code|Check Code|Balance Check Code|Offers Check Code|Plan Validity Check Code|Check|Renew|Toll Free|Aide|En cas de feu|(?:Appelez|Composez) le|Faites votre choix|Suivez les instructions de l’appel|नंबर से|पर कॉल करें/;
const formLabels = /M(?=:)|Name|Arrange (?:a|an)|I want to|(?:Buy|Rent|Sell|Let) (?:a|my) property/;
const cardWord = /(?<!\d)\d*\p{L}[\p{L}\p{M}\d]*(?:['’\p{Pd}][\p{L}\p{M}\d]+)*/u;

// Index the same components in a hidden run and in a detached excerpt.
// A surname alone must match, but "al" must not match inside "Sales".
export function cardWords(value: string) {
  return (
    value
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\d]+/gu) ?? []
  );
}

function cardTokens(known: string[]) {
  const keep = [
    ...known,
    '\\d{1,2}(?:[ap]m|h\\d{2})',
    familiarPlaces.source,
    cardPlaces.source,
    calendar.source,
    contactHeadings.source,
    formLabels.source,
    directory.source,
    departments.source,
    roles.source,
    'and|or|the|for|of|at|on|to|please|our|your|with|by|in|us|me|we|you',
    "messages?|details|mail|envelope|chat|call|ring|dial|phone|mobile|direct|fax|tel|whats ?app|send|am|pm|o[’']clock",
    cardCue.source,
    'ph|t[eé]l(?:[eé]ph?one|efon)?|phones?|mob|cell(?:phone)?|calling|hotline|helpline|landline|dial(?:ling|ing)|appel(?:ez|s)?|composez|poste|هاتف|جوال|واتساب|कॉल',
  ];
  return new RegExp(
    '\\[(?:count|masked-number|redacted|phone|email|mailto|tel|contact|name)\\]|(?<![\\p{L}\\p{M}\\d])(?:' +
      keep.join('|') +
      ")(?![\\p{L}\\p{M}\\d]|['’]\\p{L})|(" +
      cardWord.source +
      ')',
    'giu',
  );
}

// Older text-only readings may have lost the sole contact link. Cover the
// role itself (including flattened headings) and the lines on either side.
const roleWord = new RegExp('^(?:' + roles.source + '|' + departments.source + ')$', 'iu');
const roleCue =
  /(?<![\p{L}\p{M}])(?:manager|president|director|coordinator|specialist|engineer|supervisor|representative|consultant|officer|ceo|cfo|cto|coo|vp|therapist|owner|chief|partner|founder|principal|administrator|agent|technician|operator|receptionist|head|assistant|executive|مدير|مديرة)(?![\p{L}\p{M}])/iu;

function roleBlock(block: string) {
  if (roleCue.test(block)) return !/[.!?]$/.test(block) && block.split(' ').length <= 8;
  // Service headings on text-only pages are not staff roles.
  return (
    !/\b(?:services|claims?|repairs?|intake|insurance|workshop)\b/i.test(block) &&
    block
      .trim()
      .split(/ +/)
      .every((word) => roleWord.test(word))
  );
}

const marker = /\[(?:phone|email|tel|mailto|contact)\]/i;
const navigation =
  /^(?:contact(?: us)?|message|enquiry|(?:make|send) an enquiry|send us a message|chat(?: with us)?|get in touch|call now|whatsapp us)[.!]?$/i;
const genericContact =
  /\b(?:contact (?:you|form|information|clicks)|(?:my|an|general) enquir(?:y|ies)|send us a message|give us a call|the one to call|whatsapp message['’]s reference|whatsapp(?= and (?:the|our|every) ))\b/gi;

// A contact instruction can identify somebody in the same sentence. Only
// directory headings, links and actual contact details span adjacent blocks.
function cardReach(block: string, directoryNearby: boolean) {
  if (marker.test(block)) return cardSize - 1;
  if (navigation.test(block) && !directoryNearby) return -1;
  const prose = block.replace(genericContact, '');
  const rest = /\b(?:requests?|stopped|can’t|contact|ask|message|reach|write to|speak to)\b/i.test(
    prose,
  )
    ? prose
    : prose.replace(/\b(?:on|via|using) whatsapp\b/gi, '');
  if (!phoneCue.test(rest) && !cardCue.test(rest)) return -1;
  return block.split(' ').length <= 2 && !/[.!?]$/.test(block) ? cardSize - 1 : 0;
}

function screenCards(
  value: string,
  labels: string[],
  redact: (name: string) => string,
  missingHtml: boolean,
) {
  const blocks = [...value.matchAll(/[^\n\t]+/g)];
  const cards = new Map<number, string[]>();
  const staffNames: string[] = [];
  const rolesByBlock = blocks.map(([block]) => roleBlock(block));
  // The union of six-block windows reaches five neighbours in each
  // direction. Only an actual cue can start another window.
  for (const [index, [block]] of blocks.entries()) {
    const nearby = rolesByBlock.slice(Math.max(0, index - cardSize + 1), index + cardSize);
    const cue = cardReach(block, nearby.includes(true));
    const reach = cue < 0 && missingHtml && rolesByBlock[index] ? 1 : cue;
    if (reach < 0) continue;
    const last = Math.min(blocks.length - 1, index + reach);
    for (let j = Math.max(0, index - reach); j <= last; j++) {
      const other = blocks[j][0];
      if (
        j !== index &&
        !rolesByBlock[j] &&
        !roleCue.test(other) &&
        !staffCue.test(other) &&
        !/^\d/.test(other) &&
        (other.split(' ').length > 7 || (/[.!?]$/.test(other) && other.split(' ').length > 3))
      )
        continue;
      if (!cards.has(j)) cards.set(j, []);
    }
  }
  if (!cards.size && !staffCue.test(value)) return { value, cards, staffNames };
  const escape = (label: string) => label.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
  const known = labels.filter(Boolean).map(escape);
  const company = labels[0]?.match(new RegExp(cardWord, 'gu')) ?? [];
  const tokens = cardTokens([...known, ...company.map(escape)]);
  const phrases = [
    ...known,
    directoryLabel.source,
    headings.source,
    businessLabel.source,
    familiarPlaces.source,
    products.source,
    roles.source,
  ];
  const keep = new RegExp(
    '(?<![\\p{L}\\p{M}\\d])(' + phrases.join('|') + ')(?![\\p{L}\\p{M}\\d])',
    'giu',
  );
  let output = '';
  let cursor = 0;
  let run: { start: number; end: number; hidden: string[] } | undefined;
  const flush = () => {
    if (!run) return;
    const original = value.slice(run.start, run.end);
    run.hidden.push(original);
    redact(original); // Still flag a deadline or policy hidden in the run.
    output += value.slice(cursor, run.start) + '[name]';
    cursor = run.end;
    run = undefined;
  };
  for (const [index, { 0: block, index: start }] of blocks.entries()) {
    const hidden = cards.get(index);
    if (hidden) {
      for (const match of block.matchAll(tokens)) {
        const word = match[1];
        if (!word) continue;
        const offset = start + match.index;
        const end = offset + word.length;
        // Keep folded lines, inverted names and dotted initials in one run.
        if (run && /^,?\s+$/u.test(value.slice(run.end, offset))) run.end = end;
        else {
          flush();
          run = { start: offset, end, hidden };
        }
        if (/^\p{L}$/u.test(word) && value[end] === '.') run.end++;
      }
      continue;
    }
    flush();
    if (!staffCue.test(block)) continue;
    output += value.slice(cursor, start);
    output += block
      .split(keep)
      .map((part, i) =>
        i % 2
          ? part
          : part.replace(staffName, (name, offset: number) => {
              const before = part.slice(Math.max(0, offset - 24), offset);
              if (/^\p{Lu}{2,} \p{Lu}{2,}$/u.test(name) && /\bpartnership with $/i.test(before))
                return name;
              staffNames.push(name);
              return redact(name);
            }),
      )
      .join('');
    cursor = start + block.length;
  }
  flush();
  return { value: output + value.slice(cursor), cards, staffNames };
}

// Keep the exact layout already screened. A verified multi-sentence quote
// can carry exceptions beyond its first sentence.
export function screenPage(screenedPage: string, screenedQuotes: string[] = []) {
  const masked = screenedPage.trim();
  const flat = masked.toLowerCase();
  const spans = screenedQuotes.flatMap((quote) => {
    const wanted = quote.trim().toLowerCase();
    const start = flat.indexOf(wanted);
    return start < 0 ? [] : [{ start, end: start + wanted.length }];
  });
  const passages = [];
  let start = 0;
  for (const { index } of masked.matchAll(/(?<=[.!?]) /g)) {
    if (spans.some((span) => span.start < index && index < span.end)) continue;
    passages.push(masked.slice(start, index));
    start = index + 1;
  }
  passages.push(masked.slice(start));
  return passages;
}

export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(strings);
}

const topics = (text: string) =>
  subjects(
    text
      .normalize('NFKC')
      .replace(/\b(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b/gi, '$1'),
  );

// The task drives ordering only. A page with no shared words can still
// withdraw the invitation. Every unchecked page therefore blocks release.
function siteInvitation({ story_type, story, review, demo, shots, next }: FlowScript) {
  const channel = {
    1: demo.channel,
    2: 'Internal workflow',
    3: 'Website form',
    4: 'App',
    5: 'Search to website form',
    6: 'Post to direct message',
    7: 'Internal administration',
    8: 'Project board',
  }[story_type];
  return {
    task: review?.basis,
    channel,
    audience: internalStory(story_type) ? 'Owner and staff' : 'Prospective customer',
    story,
    opening: shots.s1.captions,
    day: demo.day,
    time: review?.submissionTime ?? demo.chat[0]?.time,
    staffReview: [demo.nextDay, demo.nextTime].filter(Boolean).join(' '),
    request: demo.screen ?? demo.chat,
    details: demo.rows,
    next,
  };
}

type Passage = { page: number; text: string };
const batchBytes = 9600;
const maxBatches = 6;

// Two adjacent units must fit together, even on punctuation-free pages.
// Split exceptionally long runs at words where possible, never inside a code point.
function* units(sentence: string) {
  const limit = batchBytes / 2 - 200; // Allow for two page numbers and JSON framing.
  if (Buffer.byteLength(JSON.stringify(sentence)) <= limit) {
    yield { text: sentence, separator: ' ' };
    return;
  }
  let start = 0;
  let end = 0;
  let space = 0;
  let bytes = 0;
  let separator = ' ';
  for (const char of sentence) {
    const size = Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes + size > limit) {
      const cut = space > (start + end) / 2 ? space : end;
      yield { text: sentence.slice(start, cut), separator };
      separator = cut === space ? ' ' : '';
      start = cut === space ? cut + 1 : cut;
      bytes = Buffer.byteLength(JSON.stringify(sentence.slice(start, end))) - 2;
    }
    if (char === ' ') space = end;
    bytes += size;
    end += char.length;
  }
  if (end > start) yield { text: sentence.slice(start), separator };
}

// Preserve every sentence and each pair of neighbours at least once. When
// sites repeat whole sections, split at the omitted interior so unrelated
// sentences never become neighbours in a review passage.
function distinctPassages(pages: string[][]) {
  const seen = new Set<string>();
  return pages.flatMap((sentences, index) => {
    const pairs = sentences.slice(1).map((s, i) => JSON.stringify([sentences[i], s]));
    const parts: { page: number; sentences: string[] }[] = [];
    let start = 0;
    for (const [i, pair] of pairs.entries()) {
      if (!seen.has(pair)) continue;
      if (start < i) parts.push({ page: index + 1, sentences: sentences.slice(start, i + 1) });
      start = i + 1;
    }
    if (!pairs.length || start < pairs.length)
      parts.push({ page: index + 1, sentences: sentences.slice(start) });
    for (const pair of pairs) seen.add(pair);
    return parts;
  });
}

export function siteBatches(script: FlowScript, pages: string[][]) {
  const invitation = siteInvitation(script);
  const priority = new Set(topics([invitation.task, invitation.channel].join(' ')));
  const terms = new Set(topics(strings(invitation).join(' ')));
  const ranked = distinctPassages(pages).map(({ page, sentences }) => {
    const words = new Set(topics(sentences.join(' ')));
    const score = [...terms].reduce(
      (score, term) => score + (words.has(term) ? (priority.has(term) ? 4 : 1) : 0),
      0,
    );
    return { page, sentences, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  const batches: Passage[][] = [];
  let batch: Passage[] = [];
  let bytes = 2;
  let previous: Passage | undefined;
  function append({ page, text }: Passage, separator = ' ', newPassage = false) {
    const last = batch.at(-1);
    if (!newPassage && last?.page === page) {
      last.text += separator + text;
      bytes += Buffer.byteLength(JSON.stringify(text)) - 2 + separator.length;
    } else {
      const passage = { page, text };
      bytes += Buffer.byteLength(JSON.stringify(passage)) + Number(batch.length > 0);
      batch.push(passage);
    }
  }
  for (const { page, sentences } of ranked) {
    let newPassage = true;
    for (const sentence of sentences) {
      for (const { text, separator } of units(sentence)) {
        if (!text) continue;
        const current = { page, text };
        if (bytes + Buffer.byteLength(JSON.stringify(current)) + 1 > batchBytes) {
          batches.push(batch);
          if (batches.length === maxBatches) return { invitation, batches, overflow: true };
          batch = [];
          bytes = 2;
          if (previous) append(previous);
        }
        append(current, separator, newPassage);
        newPassage = false;
        previous = current;
      }
    }
  }
  if (batch.length) batches.push(batch);
  return { invitation, batches, overflow: false };
}
