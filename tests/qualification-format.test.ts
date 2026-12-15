import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandRuleIds, qualificationFormat, ruleChecklist } from '../server/qualification-format';
import { qualificationSchema } from '../server/validation';

for (const n of [0, 1, 2, 20]) {
  test('Qualification asks for all six criteria and '+n+' complete exclusion rows', () => {
    const criteria = Array.from({length: 6}, (_, i) => 'Criterion '+i);
    const exclusions = Array.from({length:n}, (_, i) => 'Exclusion '+i);
    const shape = qualificationFormat(criteria, exclusions).json_schema.schema;
    const fields = shape.properties as Record<string, {
      minItems:number; maxItems:number;
      items:{required:string[]; properties:{criterion:{enum?:string[]}}; additionalProperties:boolean};
    }>;
    for(const [key, texts] of [['criteria',criteria],['exclusions',exclusions]] as const) {
      const rows = fields[key];
      assert.equal(rows.minItems,texts.length);
      assert.equal(rows.maxItems,texts.length);
      assert.deepEqual(rows.items.properties.criterion.enum ?? [],texts.map((_,i)=>(key==='criteria'?'C':'X')+(i+1)));
      assert.equal(rows.items.additionalProperties,false);
      for (const field of ['criterion','outcome','evidence','source_ids']) assert.ok(rows.items.required.includes(field));
      assert.equal(rows.items.required.includes('trigger_quote'), key==='exclusions');
    }
  });
}

test('The schema names rules by short ids, so long published rules cannot bloat it', () => {
  const long = 'x'.repeat(480);
  const schema = JSON.stringify(qualificationFormat([long, long + 'y'], [long + 'z']));
  assert.ok(!schema.includes(long));
  assert.ok(schema.length < 4000);
});

test('Rule ids in an answer become the published rule texts', () => {
  const criteria = ['Commercial business: sells to customers.', 'UAE presence: has a UAE office.'];
  const exclusions = ['Direct competitor: sells digital services.'];
  assert.deepEqual(ruleChecklist(criteria, exclusions).exclusions, [{ id: 'X1', rule: exclusions[0] }]);
  const out = expandRuleIds({
    criteria: [
      { criterion: 'C2', outcome: 'MATCH' },
      { criterion: '[c1]: Commercial business', outcome: 'NO_MATCH' },
      { criterion: 'X1', outcome: 'MATCH' },
      { criterion: 'C9', outcome: 'MATCH' },
      { criterion: 'C12 is not a rule id', outcome: 'MATCH' },
      { criterion: criteria[0], outcome: 'MATCH' },
    ],
    exclusions: [{ criterion: 'X1', outcome: 'NO_MATCH' }, { criterion: 'Direct competitor', outcome: 'NO_MATCH' }],
  }, criteria, exclusions) as { criteria: { criterion: string }[]; exclusions: { criterion: string }[] };
  assert.deepEqual(out.criteria.map((r) => r.criterion), [
    criteria[1], criteria[0], 'X1', 'C9', 'C12 is not a rule id', criteria[0],
  ]);
  assert.deepEqual(out.exclusions.map((r) => r.criterion), [exclusions[0], 'Direct competitor']);
  assert.equal(expandRuleIds(null, criteria, exclusions), null);
  assert.deepEqual(expandRuleIds([1], criteria, exclusions), [1]);
});

test('A stray outcome word reads as UNKNOWN and missing notes lists read as empty', () => {
  const row = (outcome: string) => ({ criterion: 'C1', outcome, evidence: 'Checked the site.', source_ids: [] });
  const answer = {
    decision: 'NEEDS_REVIEW', score: 50, confidence: 50, summary: 'S', blocker: '',
    opportunity: { summary: '', source_ids: [] },
    criteria: [row('POSSIBLE'), row('Partial'), row('no_match')],
    exclusions: [{ ...row('unclear'), trigger_quote: '' }],
    service_fit: [], conflicts: [],
    outreach: { contact_name: '', contact_role: '', contact_source_ids: [], why_qualified: '', call_script: '' },
  };
  const parsed = qualificationSchema.safeParse(answer);
  assert.ok(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues));
  assert.deepEqual(parsed.data.criteria.map((r) => r.outcome), ['UNKNOWN', 'UNKNOWN', 'NO_MATCH']);
  assert.equal(parsed.data.exclusions[0].outcome, 'UNKNOWN');
  assert.deepEqual([parsed.data.gaps, parsed.data.next_steps], [[], []]);
  assert.ok(!qualificationSchema.safeParse({ ...answer, criteria: [row('MAYBE')] }).success);
});
