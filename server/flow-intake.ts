import type { FlowMessage } from '../shared/flow-kit';

// A rejected option must never be lifted out of a longer sentence as a positive
// preference. Ambiguous replies need a new draft, even if another clause matches.
export const uncertain =
  /\b(?:no|not|never|none|nothing|neither|nor|cannot|can['’]?t|\w+n['’]t|without|except|excluding|exclude|avoid|other than|instead|rather than|anything but|only if|unless|unsure|uncertain|maybe|perhaps|possibly|unavailable|undecided|unknown|pending|unconfirmed|cancel\w*|wrong|incorrect|actually|but|or|impossible|busy|unsuitable|ruled out|forget|disregard|declined|unwanted|reject\w*)\b/i;

const timing = /\b(?:morning|afternoon|evening|midday|noon|\d{1,2}(?::\d\d)? ?[ap]m)\b/i;
const group =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:visitors?|people|adults?|guests?|children|participants?)\b/i;
const week = /\b(?:this|next) week\b/i;
const date = /\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
const vehicle = /\b(?:19|20)\d{2} [a-z][\w-]+ [\w-]+\b/i;
// With a preference, seeing a time anywhere in a sentence isn't enough.
// Accept a short answer or a clear affirmative statement about that time.
export function clearPreference(text: string) {
  if (!timing.test(text)) return true;
  const answer = text.replace(timing, '#');
  return /^(?:(?:i|we)(?:['’]d| would)? (?:prefer|like) |(?:in )?the )?#(?:,? please| (?:preferred|works(?: for (?:us|me))?|suits (?:us|me)|is (?:best|fine)))?[.!]?$/i.test(
    answer,
  );
}

export function matchesLabel(label: string, value: string) {
  if (/\b(?:preferred time|time of day|time slot)\b/i.test(label))
    return timing.test(value) && clearPreference(value);
  if (/\b(?:group size|party size|headcount)\b/i.test(label)) return group.test(value);
  if (/\bdate\b/i.test(label)) return date.test(value);
  if (/\bweek\b/i.test(label)) return week.test(value);
  return true;
}

// Parse the whole question. No trailing instruction, unmatched conjunction or
// unknown field can ride along with a correctly answered part of the request.
const questions = [
  [
    /^(?:(?:what|which) (?:preferred )?time(?: of day| slot)?(?: would (?:suit you|you prefer|work for you))?|when would suit you)$/i,
    timing,
  ],
  [/^(?:what|which) week(?: would (?:suit you|you prefer))?$/i, week],
  [/^(?:what|which) (?:day|date)(?: would (?:suit you|you prefer))?$/i, date],
  [/^how many (?:visitors|people|adults|guests|children|participants)(?: are coming)?$/i, group],
  [/^(?:(?:what|which) (?:is )?(?:your )?)?(?:car|vehicle)(?: details)?$/i, vehicle],
  [/^(?:say (?:if|whether) you can drive it|can you drive it)$/i, /\bi can drive it\b/i],
] as const;

type Intake = {
  customer: string[];
  ask: string;
  sample: string;
  attachments: NonNullable<FlowMessage['attachments']>;
  rows: { label: string; value: string; note: string }[];
};

export function answeredIntake(fields: Intake, facts: string[]) {
  const { ask, sample, attachments, rows } = fields;
  const initial = fields.customer.join(' ');
  if (uncertain.test(initial + ' ' + sample) || sample.includes('?') || !ask.endsWith('?'))
    return null;
  if (!/^(?:what|which|when|how many|can you|could you|would you)\b/i.test(ask)) return null;
  const parts = ask
    .slice(0, -1)
    .replace(/^(?:can|could|would) you (?:please )?(?:send|share|provide) /i, '')
    .split(/,\s*(?:and )?|\s+and\s+/i);
  const files = new Set<number>();
  const responses = new Set<string>();
  for (const part of parts) {
    const field = part.replace(/^(?:the|your|a) /i, '');
    const question = questions.find(([pattern]) => pattern.test(field));
    if (question) {
      const [, pattern] = question;
      const answers = sample.match(new RegExp(pattern.source, 'gi'));
      if (answers?.length !== 1 || pattern.test(initial) || responses.has(answers[0])) return null;
      const answer = answers[0];
      if (pattern === timing && !clearPreference(sample)) return null;
      if (pattern === vehicle && !facts.some((s) => /\b(?:vehicle|car)\b/i.test(s))) return null;
      if (pattern === group && !new RegExp('\\b' + answer.split(/\s+/)[1] + '\\b', 'i').test(field))
        return null;
      responses.add(answer);
    } else if (/^insurer(?:['’]s? name)?$/i.test(field)) {
      const insurer = rows.find((r) => /^insurer$/i.test(r.label))?.value;
      if (
        !insurer ||
        !/^\p{Lu}[\p{L} -]+$/u.test(insurer) ||
        timing.test(insurer) ||
        initial.includes(insurer) ||
        !sample.split(/[.,]/).some((s) => s.trim() === insurer) ||
        !facts.some((s) => /\binsurer\b/i.test(s))
      )
        return null;
    } else {
      if (
        !/^(?:(?:police|accident) report|report|photos?|(?:[a-z]+ )?maps?|plans?|drawings?)$/i.test(
          field,
        )
      )
        return null;
      const item = new RegExp('\\b' + field + '\\b', 'i');
      const index = attachments.findIndex(
        (a) => item.test(a.label) && a.kind === (/photos?/i.test(field) ? 'photo' : 'pdf'),
      );
      if (index === -1 || files.has(index) || !facts.some((s) => item.test(s))) return null;
      files.add(index);
    }
  }
  return files.size === attachments.length ? [...responses] : null;
}

// Only display a complete, quoted instruction within this limited vocabulary.
// Anything else falls back to IMT's neutral acknowledgement.
export function intakeInstruction(text: string) {
  return /^(?:please )?(?:(?:bring|send|attach|include) (?:your |the |a )?(?:walking shoes|(?:police |accident )?report|photos?|plans?|drawings?|trail map)|ask your insurer to confirm [\p{L} -]{2,40} for your claim before the car is moved)\.$/iu.test(
    text,
  );
}
