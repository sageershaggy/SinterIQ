/**
 * Text that AI wrote about a company for the team, made safe to put in front of that company.
 * Evidence codes such as "(E3, E5)" are removed, and any sentence that talks about scoring, evidence
 * or whether the company is in scope is dropped.
 */
const codes = /\s*[([]\s*E\d+(?:\s*(?:,|;|&|and|-|–)\s*E\d+)*\s*[)\]]/g;
const internal =
  /\b(?:E\d+|scope|scor(?:e|es|ed|ing)|rubric|criteri(?:a|on)|(?:dis|un)?qualif(?:y|ies|ied|ying|ication)|exclu(?:ded|sion)|this project|outside the|target (?:market|region|customer)s?|evidenc(?:e|ed|es)|signals?|sources?|needs? review|unknown|not (?:stated|shown|confirmed|verified)|(?:is|are|was|were) (?:stated|shown|confirmed|verified|documented)|(?:does|do|did) not (?:show|say|state|prove|confirm)|no shown|pages? read|this run|be read|unclear|GCC fit)\b/i;
export const outwardText = (value: string) =>
  value
    .replace(codes, '')
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !internal.test(sentence))
    .join(' ')
    .trim();

/** "Al Noor Trading Co. (L.L.C)" is "Al Noor Trading" when a person says it. "Smith & Co" stays. */
const legalEnd =
  /[\s,(-]+(?:l\.?\s?l\.?\s?c|f\.?\s?z\.?(?:\s?-?\s?l\.?l\.?c|\s?c\.?o|\s?c|\s?e)|w\.?l\.?l|p\.?\s?j\.?\s?s\.?\s?c|est|ltd|limited|inc|corp|gmbh|pvt|pte|plc|(?<!(?:&|and)\s*)co)\.?\s*\)?$/i;
export function shortCompanyName(name: string) {
  let short = name.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  const whole = short;
  for (let next = ''; ; short = next) {
    next = short.replace(legalEnd, '').trim();
    if (next === short || next.length < 2) break;
  }
  return short || whole;
}

/** The start of an email: "Hello Dana", "Hello Dr. Ahmed", or "Hello" when there is no usable name. */
export function greeting(name: string) {
  const [first = '', second = ''] = name.trim().split(/\s+/);
  const called = /^(?:mr|mrs|ms|miss|dr|eng|prof|sheikha?)\.?$/i.test(first)
    ? second && first + ' ' + second
    : first;
  return /^\p{L}[\p{L}'’. -]*$/u.test(called) ? 'Hello ' + called : 'Hello';
}
