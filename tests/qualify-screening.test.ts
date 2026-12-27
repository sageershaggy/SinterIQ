import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualify } from '../server/ai';
import type { Evidence, Lead } from '../shared/types';
import { publishedHtml } from '../server/published-html';

test('scoring never sends an address or a phone number, and leaves the stored evidence alone', async () => {
  const content =
    'Harbour Pumps makes 1,250,000 pumps a year since 2004-05-01. Write to sam.reed@harbour-pumps.example or call +971 4 555 0123.';
  const evidence: Evidence[] = [
    { id: 'E1', kind: 'website', title: 'harbour-pumps.example/', url: 'https://harbour-pumps.example/', content, captured_at: '2026-12-27T00:00:00Z' },
  ];
  let sent = '';
  await assert.rejects(
    qualify(
      {} as never,
      { project: { name: 'Pumps' }, rubric: { criteria: ['Makes pumps'], exclusions: [] } } as never,
      { id: 1, project_id: 1, name: 'Harbour Pumps', website: 'https://harbour-pumps.example/' } as Lead,
      evidence,
      async (_config, system, input) => {
        sent += system + JSON.stringify(input);
        throw new Error('stop here');
      },
    ),
    /stop here/,
  );
  assert.match(sent, /1,250,000 pumps a year since 2004-05-01/);
  assert.doesNotMatch(sent, /sam\.reed|555 0123/);
  assert.equal(evidence[0].content, content);
});

test('an address hidden off the page is not a published address', () => {
  const read = publishedHtml(
    '<p>desk@pumps.example</p><p style="left:-9999px">trap@pumps.example</p><dialog>shut@pumps.example</dialog><p style="visibility:hidden">fade@pumps.example</p>',
  );
  assert.match(read, /desk@pumps/);
  assert.doesNotMatch(read, /trap@|shut@|fade@/);
});
