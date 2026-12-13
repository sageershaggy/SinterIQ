import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const dir = new URL('../../plans/imt-v2/phase-4/', import.meta.url);
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const guide = read('test-guide.md');
const ids = new Set();
const tasks = readdirSync(dir)
  .filter((file) => /^task-0[1-5]-.*\.md$/.test(file))
  .sort();
assert.equal(tasks.length, 5);
for (const file of tasks) {
  const task = '4.' + Number(file.slice(5, 7));
  const section = read(new URL(file, dir)).split('## Acceptance')[1].split('## ')[0];
  const items = [...section.matchAll(/^- \[[ xX]\] (.+)$/gm)];
  assert.ok(items.length > 0, file);
  items.forEach(([, text], i) => {
    const id = task + '-A' + (i + 1);
    const rows = guide.split(/\r?\n/).filter((row) => row.startsWith('| ' + id + ' |'));
    assert.equal(rows.length, 1, id);
    assert.ok(rows[0].includes(task + ', acceptance ' + (i + 1) + '.'), id);
    ids.add(id);
    console.log(id, text);
  });
}
assert.equal([...guide.matchAll(/^\| 4\.\d+-A\d+ \|/gm)].length, ids.size);
for (const role of ['Manager', 'BDA', 'Sales'])
  assert.ok(read('user-guide.md').includes('## ' + role));
const csv = read('test-companies.csv').trim().split(/\r?\n/).slice(1);
assert.equal(csv.length, 12);
for (const row of csv) {
  const fields = row.split(',');
  assert.equal(fields.length, 11);
  assert.match(fields[1], /^https:\/\/fourbridge\d+\.example\.(com|org)$/);
  assert.match(fields[8], /^qa\d+@example\.(com|org)$/);
  assert.match(fields[9], /^\+1 503 555 01\d\d$/);
}
console.log(ids.size, 'acceptance items mapped. This checks coverage only.');
