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
    return {
      ...list(object({
        criterion: names.length ? choice(...new Set(names)) : string,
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
