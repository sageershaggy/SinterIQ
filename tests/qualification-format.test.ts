import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualificationFormat } from '../server/qualification-format';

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
      assert.deepEqual(rows.items.properties.criterion.enum ?? [],texts);
      assert.equal(rows.items.additionalProperties,false);
      for (const field of ['criterion','outcome','evidence','source_ids']) assert.ok(rows.items.required.includes(field));
      assert.equal(rows.items.required.includes('trigger_quote'), key==='exclusions');
    }
  });
}
