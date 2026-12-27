import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readerNamesCompany, readerShowsCountry } from '../server/reader-proof';

test('a reader may quote an ordinary address, but not a market', () => {
  const uae = 'United Arab Emirates';
  for (const quote of [
    '33rd Floor, Aspect Towers, Business Bay, Dubai, UAE',
    'Showroom 4, Industrial Area 4, P.O. Box 28551, Sharjah',
    'Building A, Office 2, M9 Mussafah',
    'دبي، مدينة دبي الطبية',
    'Jebal Ali, Industrial Area 3 U.A.E',
    'Our team is based at Dubai Airport Free Zone and supports customers across the UAE.',
  ])
    assert.equal(readerShowsCountry(uae, quote), true, quote);
  for (const quote of [
    'We ship to Dubai and Oman',
    'Trusted by clients in the UAE',
    'Office 5, Muscat, Oman',
    'Karama Centre, Kuwait Street',
    '',
  ])
    assert.equal(readerShowsCountry(uae, quote), false, quote);
  assert.equal(readerShowsCountry('France', 'We ship to France.'), false);
});

test('a name counts when only its spaces or legal form differ, never from a web address', () => {
  assert.equal(readerNamesCompany('Avant Garde Logistics Llc', 'Avantgarde Logistics LLC Office 206'), true);
  assert.equal(readerNamesCompany('X Plus', 'At Xplus, we believe'), true);
  assert.equal(readerNamesCompany('X Plus', 'Write to hello@xplus.com or visit xplus.com'), false);
  assert.equal(readerNamesCompany('Harbour Pumps', 'Harbour Valves makes valves'), false);
  assert.equal(readerNamesCompany('Kps', 'We fix kpsonal items'), false);
});
