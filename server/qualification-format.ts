/**
 * Short ids the model answers with instead of copying each rule's text: C1, C2 … for criteria and
 * X1, X2 … for exclusions. Published rules run to several hundred characters. As enum values they
 * made Google reject the structured-output schema ("too many states"), which silently dropped the
 * call back to unconstrained JSON, and cheaper models then shortened the copied text.
 */
export const ruleId = (kind: 'criteria' | 'exclusions', index: number) =>
  (kind === 'criteria' ? 'C' : 'X') + (index + 1);

/** The rules with their ids, as the model sees them. */
export function ruleChecklist(criteria: string[], exclusions: string[]) {
  return {
    criteria: criteria.map((rule, i) => ({ id: ruleId('criteria', i), rule })),
    exclusions: exclusions.map((rule, i) => ({ id: ruleId('exclusions', i), rule })),
  };
}

/**
 * Replaces an answer's rule ids with the published rule texts, so every later check still pairs
 * answers with rules by their text. "C2", "c2", "[C2]" and "C2: Commercial business…" all name
 * the second criterion. Anything else, including an id from the other list or out of range, is
 * left as given and is then reported as a missing rule. A full rule text still works.
 */
export function expandRuleIds(raw: unknown, criteria: string[], exclusions: string[]): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const answer = { ...(raw as Record<string, unknown>) };
  for (const [kind, rules] of [['criteria', criteria], ['exclusions', exclusions]] as const) {
    const rows = answer[kind];
    if (!Array.isArray(rows)) continue;
    answer[kind] = rows.map((row) => {
      if (!row || typeof row !== 'object' || typeof row.criterion !== 'string') return row;
      const id = /^\s*\[?\s*([CX])\s*-?\s*(\d{1,2})\s*\]?\s*(?:$|[:.)\-–—])/i.exec(row.criterion);
      if (!id || id[1].toUpperCase() !== (kind === 'criteria' ? 'C' : 'X')) return row;
      const rule = rules[Number(id[2]) - 1];
      return rule === undefined ? row : { ...row, criterion: rule };
    });
  }
  return answer;
}

// Require complete rule rows during generation. The application still checks
// every published rule, evidence reference and score after parsing.
export function qualificationFormat(criteria: string[], exclusions: string[]) {
  const string = { type: 'string' };
  const percent = { type: 'integer', minimum: 0, maximum: 100 };
  const list = (items: object) => ({ type: 'array', items });
  const object = (properties: Record<string, object>) => ({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  const choice = (...values: string[]) => ({ type: 'string', enum: values });
  const source_ids = list(string);
  function rules(names: string[], exclusion: boolean) {
    const ids = names.map((_, i) => ruleId(exclusion ? 'exclusions' : 'criteria', i));
    return {
      ...list(object({
        criterion: ids.length ? choice(...ids) : string,
        outcome: choice('MATCH', 'NO_MATCH', 'UNKNOWN'),
        evidence: string,
        source_ids,
        ...(exclusion ? { trigger_quote: string } : {}),
      })),
      minItems: names.length,
      maxItems: names.length,
    };
  }
  return {
    type: 'json_schema',
    json_schema: {
      name: 'company_qualification',
      strict: true,
      schema: object({
        decision: choice('QUALIFIED', 'NOT_A_TARGET', 'NEEDS_REVIEW'),
        score: percent,
        confidence: percent,
        summary: string,
        blocker: string,
        opportunity: object({ summary: string, source_ids }),
        criteria: rules(criteria, false),
        exclusions: rules(exclusions, true),
        service_fit: list(object({
          category: string, fit: choice('GOOD', 'POSSIBLE', 'NONE'), reason: string, source_ids,
        })),
        conflicts: list(object({
          field: choice('city', 'country', 'industry', 'employee_count'),
          record_value: string, found_value: string, quote: string, source_ids,
        })),
        gaps: list(string),
        next_steps: list(string),
        outreach: object({
          contact_name: string, contact_role: string, contact_source_ids: source_ids,
          why_qualified: string, call_script: string,
        }),
      }),
    },
  };
}
