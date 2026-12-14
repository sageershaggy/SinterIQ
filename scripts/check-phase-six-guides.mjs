import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const tasks = new URL('../docs/plans/imt-v2/phase-6/', import.meta.url);
const guides = new URL('../docs/guides/phase-6/', import.meta.url);
const guide = readFileSync(new URL('test-guide.md', guides), 'utf8');
const cases = [];
for (const name of readdirSync(tasks).sort()) {
  const task = name.match(/^task-(\d+)-.*\.md$/);
  if (!task) continue;
  const text = readFileSync(new URL(name, tasks), 'utf8');
  const rows = text.match(/^- \[[ xX]\] .+/gm) ?? [];
  assert.ok(rows.length, 'Missing checklist in ' + name);
  for (const [index] of rows.entries()) {
    const ref = '6.' + Number(task[1]) + ', acceptance ' + (index + 1);
    assert.equal(guide.split('| ' + ref + ' |').length, 2, 'Expected one case for ' + ref);
    cases.push(ref);
  }
}
assert.equal(guide.match(/^\| 6\.\d+, acceptance \d+ \|/gm)?.length, cases.length);
console.log(cases.length + ' Phase 6 checklist items have unique guide cases.');
