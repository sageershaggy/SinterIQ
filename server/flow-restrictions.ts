import { insurerInstruction } from './flow-approved';

// Policy language is independent of the chosen story and of the words used to
// rank positive evidence. Keep even tentative limits for the meaning check.
const negative =
  /\b(?:no|none|neither|nor|not|never|nothing|cannot|can['’]?t|\w+n['’]t|without|avoid\w*|unable|unavailab\w*|unaccept\w*|unsupport\w*|ineligib\w*|impossible|invalid|inaccessible|unusable|inoperable|out of service|out of action|prohibit\w*|forbid\w*|disallow\w*|refus\w*|reject\w*|declin\w*|den(?:y|ied|ies)|ban(?:ned|s|ning)?)\b/i;
const interruption =
  /\b(?:stop\w*|suspend\w*|suspension\w*|paus\w*|halt\w*|ceas\w*|cancel\w*|discontinu\w*|withdraw\w*|withdrew|retir\w*|end(?:s|ed|ing)?|clos(?:e[ds]?|ing|ure)|shut\w*|postpon\w*|defer\w*|delay\w*|expir\w*|remov\w*|terminat\w*|disabl\w*|block\w*|inactive|offline|outage|temporar\w*|on hold|on hiatus|fully booked|wait[- ]?list\w*|coming soon|pending|resume\w*|reopen\w*|phas\w* out|winding down|wound down|indefinit\w*|interrup\w*|on (?:a )?break|capacity|fully subscribed|sold[- ]out)\b/i;
const condition =
  /\b(?:only|solely|exclusiv\w*|strictly|limit\w*|restrict\w*|reserv\w*|exclu[ds]\w*|except\w*|outside|apart from|other than|eligib\w*|must|mandatory|require[ds]?|requiring|prerequisite\w*|contingent|need(?:s)? to|have to|has to|subject to|depend\w*|conditional\w*|if|unless|until|provided that|as long as|prior to|before|after|during|between|from now|starting|effective|as of|prior approval|under review|as soon as|as available|at (?:our|the) discretion|minimum|maximum|at least|at most|up to|by appointment|in person|in advance|upon request|on request|by invitation)\b/i;
const routing =
  /\b(?:instead|rather than|redirect\w*|rerout\w*|forward(?:ed|ing)? to (?:our |the )?(?:portal|website|form|branch|office)|now (?:take|accept|handle|process)\w*|divert\w*|switch\w*|replac\w*|moved?|transferr\w*|direct(?:ed|ing)? (?:all|your|to)|(?:by|via|over the) (?:tele)?phone|call (?:us )?(?:to|for)|(?:book|apply|request|submit|contact)\w* (?:directly )?(?:through|at) (?:the |our )?(?:branch|office|portal|desk)|(?:please )?use (?:our |the )?(?:phone|portal|form|website|app|e-?mail|whatsapp)|(?:whatsapp|e-?mail|phone|portal|(?:web|contact|enquiry) form) (?:is |can be used |is reserved )?for)\b/i;
// Identifying the company's sole location doesn't limit intake. Keep testing
// the rest of the sentence, including any restrictions at that location.
export function limiting(text: string) {
  const policy = text
    .replace(/\b(?:tel\.?|phone|mobile|licence|reg\.?) no\.(?= *(?:\d|\[phone\]))/gi, '')
    .replace(
      /\b(our|the|[\p{L}]+['’]s) only (?=(?:current )?(?:physical )?(?:workshop|office|clinic|branch|location)\b)/giu,
      '$1 ',
    );
  return [negative, interruption, condition, routing].some((pattern) => pattern.test(policy));
}

// Do not break a rule at a semicolon, or let a dependent exception turn into
// standalone proof. Preserve the words and punctuation of the verified source.
export function partitionQuote(quote: string) {
  const parts = quote
    .trim()
    .split(
      /(?<!\b(?:Mr|Mrs|Ms|Dr|Prof)\.)(?<!\b(?:No|Reg)\.(?=\s+(?:\d|\[phone\])))(?<=[.!?])\s+|[\r\n]+/i,
    );
  const groups: string[] = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    const previous = groups.at(-1);
    if (
      previous &&
      (/^(?:except\w*|unless|but|however|instead|otherwise|subject to|only|until|provided|this|these|those|it|they|such|coming soon|valid|excluding|if|during|after|before|pending|suspended|cancelled|closed|unavailable|on hold|no longer|not available)\b/i.test(
        part,
      ) ||
        /[:,;]$/.test(previous) ||
        /^(?:[\p{L}-]+ ){1,3}only[.!]?$/iu.test(part))
    ) {
      groups[groups.length - 1] += ' ' + part;
    } else groups.push(part);
  }
  const facts: string[] = [];
  const restrictions: string[] = [];
  for (const text of groups) {
    // The approved insurer reminder concerns moving a car after an accident.
    // It does not restrict the channel, service or customer.
    if (limiting(text) && text !== insurerInstruction) restrictions.push(text);
    else if (text) facts.push(text);
  }
  return { facts, restrictions };
}

// Match meaningful words in the requested work, choices and channels, without
// tying policies to one exact spelling, inflection or service taxonomy.
export function subjects(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/\be[- ]mail\b/g, 'email')
      .replace(/\b(?:online|website|enquiry|contact) forms?\b/g, 'web form')
      .replace(/\bwhats[- ]app\b/g, 'whatsapp')
      .replace(/\b(?:booking|appointments?|reservations?|bookings|book)\b/g, 'booking')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .map((w) => w.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, ''))
    .filter(
      (w) =>
        !/^(?:a|an|the|and|or|on|to|of|for|it|we|you|i|our|with|in|by|at|is|are|do|have|can|could|should|what|which|who|how|like|would|need|this|that|here|about|your|any|from|team|help|please|detail|send|check|request|enquiry|service|information|option|review|submit|new|their|all|through|my|us|be|will|s|d|re)$/.test(
          w,
        ),
    );
}

export function conflictsWithRequest(restrictions: string[], request: string) {
  const invited = new Set(subjects(request));
  return restrictions.some(
    (text) =>
      // A separate permissive clause may describe another option. Preserve
      // both clauses for review and match the limit to its own subject.
      text
        .split(/,\s+(?=(?:some|others?|we|they) (?:can|may)\b)/i)
        .some((clause) => limiting(clause) && subjects(clause).some((word) => invited.has(word))) ||
      /\b(?:phone only|all (?:requests|bookings|services|enquiries)|no (?:requests|bookings|enquiries)|intake|weekends?|weekdays?)\b/i.test(
        text,
      ),
  );
}
