/**
 * Parses a robots.txt body (RFC 9309 subset) and returns an allow predicate for URLs on that site.
 * Matches a group naming `userAgent` (default InnovistaResearchAI) first, falling back to `*`.
 * Longest matching path rule wins; ties go to Allow.
 */
/** robots.txt is read up to 512 KB. These bounds keep matching cheap. */
const maxRobotsLines = 40_000;
const maxRobotsRules = 5_000;

// RFC 9309 §2.2.2. Compare UTF-8 escapes consistently, decoding only unreserved
// ASCII. Encoded delimiters, %2A and %24 stay distinct from /, * and $ syntax.
function comparisonPath(value: string) {
  return value.replace(/%[\da-f]{2}|[^\x21-\x7e]+/gi, (part) => {
    if (!part.startsWith('%')) return encodeURIComponent(part.replace(/[\ud800-\udfff]/gu, '\ufffd'));
    const char = String.fromCharCode(parseInt(part.slice(1), 16));
    return /[a-z0-9._~-]/i.test(char) ? char : part.toUpperCase();
  });
}

export function parseRobotsTxt(
  text: string,
  userAgent = 'InnovistaResearchAI',
): (url: string) => boolean {
  interface Rule {
    allow: boolean;
    pattern: string;
    length: number;
  }
  const agentToken = userAgent.toLowerCase().split('/')[0];
  const specific: Rule[] = [];
  const wildcard: Rule[] = [];

  let activeAgents: string[] = [];
  let seenRuleInGroup = false;

  // A file larger than these limits is refused whole: a rule past a limit must never be lost.
  // RFC 9309 allows CRLF, CR or LF line endings.
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > maxRobotsLines && lines.slice(maxRobotsLines).some(line => line.trim())) return () => false;
  for (const rawLine of lines) {
    const clean = rawLine.replace(/#.*$/, '').trim();
    if (!clean) continue;
    const colon = clean.indexOf(':');
    if (colon <= 0) continue;
    const field = clean.slice(0, colon).trim().toLowerCase();
    const value = clean.slice(colon + 1).trim();

    if (field === 'user-agent') {
      if (seenRuleInGroup) {
        activeAgents = [];
        seenRuleInGroup = false;
      }
      if (value) activeAgents.push(value.toLowerCase());
      continue;
    }

    if (field !== 'allow' && field !== 'disallow') continue;
    seenRuleInGroup = true;
    if (!activeAgents.length) continue;
    if (!value) continue;

    const pattern = comparisonPath(value);
    const rule: Rule = {
      allow: field === 'allow',
      pattern,
      length: pattern.length,
    };
    const matchesSpecific = activeAgents.some(
      (a) => a !== '*' && (agentToken.startsWith(a) || a.startsWith(agentToken)),
    );
    const matchesWildcard = activeAgents.includes('*');
    if (matchesSpecific) specific.push(rule);
    if (matchesWildcard) wildcard.push(rule);
  }
  const rules = specific.length ? specific : wildcard;
  if (rules.length > maxRobotsRules) return () => false;
  if (!rules.length) return () => true;

  const matchesRule = (target: string, pattern: string): boolean => {
    const collapsed = pattern.replace(/\*+/g, '*');
    const anchoredEnd = collapsed.endsWith('$');
    const body = anchoredEnd ? collapsed.slice(0, -1) : collapsed;
    if (!body.includes('*')) {
      return anchoredEnd ? target === body : target.startsWith(body);
    }
    const parts = body.split('*');
    let pos = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      if (i === 0) {
        if (!target.startsWith(part)) return false;
        pos = part.length;
      } else if (anchoredEnd && i === parts.length - 1) {
        return target.length - part.length >= pos && target.endsWith(part);
      } else {
        const idx = target.indexOf(part, pos);
        if (idx < 0) return false;
        pos = idx + part.length;
      }
    }
    return anchoredEnd ? pos === target.length || body.endsWith('*') : true;
  };

  return (rawUrl: string) => {
    let target: string;
    try {
      const parsed = new URL(rawUrl);
      target = comparisonPath(parsed.pathname + parsed.search);
    } catch {
      return false;
    }
    let best: Rule | null = null;
    for (const rule of rules) {
      if (!matchesRule(target, rule.pattern)) continue;
      if (
        !best ||
        rule.length > best.length ||
        (rule.length === best.length && rule.allow && !best.allow)
      ) {
        best = rule;
      }
    }
    return best ? best.allow : true;
  };
}
