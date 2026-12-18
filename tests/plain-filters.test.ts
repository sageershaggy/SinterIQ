import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFacetParams } from '../shared/lead-filters';
import { parsePlainFilters } from '../shared/plain-filters';

const now = Date.parse('2026-12-17T11:00:00Z');
for (const [phrase, expected] of [
  [
    'qualified companies in UAE with no email',
    { lead_status: 'QUALIFIED', country: 'United Arab Emirates', email_status: 'NOT_CONTACTED' },
  ],
  ['my overdue calls', { assignee: 'me', search: 'calls:overdue' }],
  [
    'not a fit this week',
    { lead_status: 'NOT_A_FIT', added: 'CUSTOM', added_from: '2026-12-14', added_to: '2026-12-17' },
  ],
  ['new companies from LinkedIn', { lead_status: 'NEW', search: 'source:LinkedIn' }],
  ['unassigned in Germany', { assignee: 'none', country: 'Germany' }],
  ['assigned to me', { assignee: 'me' }],
  ['companies in the United Kingdom', { country: 'United Kingdom' }],
  ['replied in USA', { lead_status: 'REPLIED', country: 'United States' }],
  ['my proposals', { assignee: 'me', lead_status: 'PROPOSAL' }],
  ['WON this month', { lead_status: 'WON', added_from: '2026-12-01' }],
  ['lost last week', { lead_status: 'LOST', added_from: '2026-12-07', added_to: '2026-12-13' }],
  ['qualified today', { added: 'TODAY' }],
  ['companies added yesterday', { added_from: '2026-12-16', added_to: '2026-12-16' }],
  ['call booked', { lead_status: 'CALL_BOOKED' }],
  ['audit sent', { lead_status: 'AUDIT_SENT' }],
  ['contacted companies in India', { lead_status: 'CONTACTED', country: 'India' }],
  ['new last 7 days', { added: '7D' }],
  ['my leads last 30 days', { added: '30D' }],
  ['companies without a website', { research: 'NO_WEBSITE' }],
  ['not researched', { research: 'NOT_RESEARCHED' }],
  ['missing details', { research: 'MISSING_DETAILS' }],
  ['needs review', { qualification: 'NEEDS_REVIEW' }],
  ['no calls yet', { call: 'NONE' }],
  ['unsubscribed', { email_status: 'UNSUBSCRIBED' }],
  ['interested in Canada', { email_status: 'INTERESTED', country: 'Canada' }],
  ['added by me', { creator: 'me' }],
  ['not contacted', { email_status: 'NOT_CONTACTED' }],
  ['my later companies', { lead_status: 'LATER', assignee: 'me' }],
  ['new from Upwork', { lead_status: 'NEW', search: 'source:Upwork' }],
] as const)
  test(phrase, () => {
    const result = parsePlainFilters(phrase, now, 'UTC');
    const params = new URLSearchParams(result.query);
    for (const [key, value] of Object.entries(expected)) assert.equal(params.get(key), value, key);
    assert.deepEqual(result.unknown, []);
    assert.ok(result.chips.length);
    assert.deepEqual(parseFacetParams(result.query), result.facets);
  });

test('whole words, duplicates, unknown words, multiple countries and local dates', () => {
  const result = parsePlainFilters('my MY newest leads in UAE or UK, sparkling!', now, 'UTC');
  assert.deepEqual(result.unknown, ['newest', 'sparkling']);
  assert.deepEqual(result.facets.country, ['United Arab Emirates', 'United Kingdom']);
  assert.deepEqual(result.facets.assignee, ['me']);
  assert.deepEqual(parsePlainFilters('Newcastle Ltd').chips, []);
  assert.equal(
    parsePlainFilters('this week', Date.parse('2026-12-13T22:00:00Z'), 'Asia/Dubai').facets
      .added_from,
    '2026-12-14',
  );
});
