/** For every prompt that judges a website or writes to its owner. */
export const captureRule =
  'Counters at zero, unfilled template fields, loading text, cookie or JavaScript messages and missing images only show how a page was captured. They are never a fault, so never mention them. Marks such as [redacted] are ours, not the website\'s, and never belong in your answer.';

/** What our own screening leaves in place of a contact detail or a name. */
export const screenMark = /\[(?:redacted|phone|email|name|hidden [a-z]+)\]/i;

const zero = String.raw`(?<![\d.,])(?:zero|0)\b\+?(?![-.,]?\d|-|\s*(?:to\b|°|%|tolerance|waste|emissions?|carbon|defects?|downtime|harm|accidents?|incidents?|injur))`;
const captureFaults = [
  /\blorem ipsum\b|\bplaceholders?\b|\{\{|\bunfilled\b|\b(?:dummy|filler) (?:text|copy|content)\b|\btemplate (?:text|fields?|wording)\b/i,
  new RegExp(
    String.raw`\b(?:figures?|counters?|statistics|stats|numbers|totals?|metrics|counts?)\b[^.!?]{0,60}\b${zero}`,
    'i',
  ),
  new RegExp(String.raw`\b(?:show|display|read|say|stuck|stand|sit)(?:s|ing)?\b[^.!?]{0,40}(?:\b|["'“‘])${zero}`, 'i'),
  /(?<![\d.,])\b0\s*\+?\s*(?:years?|projects?|(?:happy |satisfied )?(?:clients?|customers?)|employees|countries|awards|products)\b/i,
  /\bloading (?:text|messages?|screens?|spinners?|indicators?)\b|\b(?:still|stuck on|say|says|show|shows|showing|read|reads|display|displays)\s+["'“‘]?loading\b(?!\s+(?:bay|dock|ramp|arm|platform|equipment|system|point|area|and\b))|^\W*loading\W*$/i,
  /\b(?:enable|requires?|needs?|turn on|without) java ?script\b|\bjava ?script (?:messages?|notices?|warnings?|errors?|must be|is (?:disabled|required|not enabled))\b/i,
  /\bcookies? (?:messages?|notices?|banners?|pop-?ups?|warnings?)\b/i,
  /\b(?:missing|broken) (?:images?|pictures?|photos?)\b|\b(?:images?|pictures?|photos?) (?:are|is|do|does|did|fail|fails|appear|appears) (?:not |to )?(?:missing|broken|load)\b/i,
];

/** The plain cases of an answer that takes the way a page was captured or screened for a fault of the company. */
export const reportsCapture = (text: string) => screenMark.test(text) || captureFaults.some((fault) => fault.test(text));
