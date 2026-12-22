import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app';
import { clip, ruleFacts } from '../server/assistant/company-sources';
import { textMask } from '../server/assistant/projections';
import { openDatabase } from '../server/database';
import { briefSourceLabel, CompanyBrief } from '../src/assistant/CompanyBrief';

void createApp; // Loads the server modules in their usual order.
const at = '2026-12-22T09:00:00.000Z';

function db(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-brief-text-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

test('a common word in an account name is not masked everywhere, while the name still is', (t) => {
  const d = db(t);
  d.prepare(
    "INSERT INTO accounts(id,username,name,password_hash,role,created_at) VALUES(1,'b','Business Development','','admin',?),(2,'m','Mark Kowalczyk','','researcher',?)",
  ).run(at, at);
  const { clean } = textMask(d);
  assert.equal(
    clean('A privately owned commercial business. Business hours apply.'),
    'A privately owned commercial business. Business hours apply.',
  );
  assert.match(clean('Ask Business Development for the file'), /\[redacted\]/);
  assert.doesNotMatch(clean('Ask Business Development for the file'), /Development/);
  // A person's name part is still masked on its own.
  assert.doesNotMatch(clean('Kowalczyk called'), /Kowalczyk/);
  assert.doesNotMatch(clean('Ask Mark about it'), /Mark/);
});

test('brief text is cut at a word boundary with an ellipsis', () => {
  const text = 'A UAE location means the company has an office in the region and can be visited';
  const cut = clip(text, 20);
  assert.equal(cut, 'A UAE location…');
  assert.ok(cut.length <= 20);
  assert.equal(clip('Short text', 20), 'Short text');
  assert.equal(clip('Unablepartofaverylongword', 10), 'Unablepar…');
});

test('"No verified quote saved" appears once, not on every matched rule', () => {
  const field = (value: string) => value;
  const rule = (name: string, quote: string | null, outcome = 'MATCH') => ({
    rule: name,
    kind: 'must' as const,
    outcome,
    explanation: '',
    quote,
    page: null,
  });
  const { fit, gaps } = ruleFacts(
    [
      rule('Commercial business', null),
      rule('UAE office', null),
      rule('Sells pets', 'We sell pets'),
    ],
    164,
    field,
  );
  const all = [...fit, ...gaps].map((f) => f.text).join('\n');
  assert.equal(all.match(/No verified quote/g)?.length, 1, all);
  assert.match(all, /Matched · Sells pets · “We sell pets”/);
  assert.match(all, /2 matched rules/);
});

test('briefs show plain source labels instead of internal tags', () => {
  assert.equal(briefSourceLabel('Check #164 rule 1'), 'Qualification check');
  assert.equal(briefSourceLabel('DNA #59'), 'Website');
  assert.equal(briefSourceLabel('Company flow'), 'Next step');
  assert.equal(briefSourceLabel('Website change #3'), 'Website change');
  assert.equal(briefSourceLabel('Hand-off'), 'Hand-off');
  const html = renderToStaticMarkup(
    createElement(CompanyBrief, {
      content:
        '## Why it fits\n- Matched · Sells pets [Check #164 rule 3]\n- “We sell pets” [DNA #59]',
    }),
  );
  assert.doesNotMatch(html, /Check #|DNA #/);
  assert.match(html, /Qualification check/);
});
