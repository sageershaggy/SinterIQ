import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readerNamesCompany, readerShowsCountry } from '../server/reader-proof';

test('country proof needs affirmative local presence in prose, even for a clipped quote', () => {
  for (const statement of [
    'We have zero offices in Dubai.',
    'We lack an office in Dubai.',
    'All of our offices are outside Dubai.',
    'We operate exclusively outside the UAE.',
    'You can buy our products in Dubai.',
    'We only accept orders from Dubai.',
    'All of our operations are outside Dubai.',
    'Dubai is a place where our goods can be purchased.',
    'Our partners in Dubai, UAE',
    'Our only connection to Dubai is selling pumps there.',
    'Dubai is where we sell our pumps.',
    'We have no offices in the U.A.E.',
    'We have no presence in the UAE.',
    'Dubai is not where we are located.',
    'We have 0 branches in Dubai.', 'Our company admires Dubai.',
    'We attended a conference in Dubai.', 'Our products are popular in Dubai.',
    'We have offices in Paris and take orders from Dubai.',
    'Our headquarters are in Paris and we love Dubai.',
    'Example Workshop loves Dubai.', 'Our office supports Dubai customers.',
    'We have 0 local offices in Dubai.', 'Headquartered in France with offices in Dubai, UAE.',
  ]) {
    const place = statement.match(/Dubai|U\.?A\.?E/i)![0];
    const page = 'Example Workshop makes tools. ' + statement + ' Contact us';
    assert.equal(readerShowsCountry('UAE', statement), false, statement);
    assert.equal(readerShowsCountry('UAE', statement, page), false, statement);
    assert.equal(readerShowsCountry('UAE', place, page), false, statement);
  }
});

test('navigation and contact labels around an address are separate from location prose', () => {
  const address = 'P.O.Box: 7553 Dubai, UAE';
  for (const page of [
    'Home Products Sales Contact Us ' + address,
    address + ' Tel: 123456789 Sales: sales@workshop-tools.de',
    'Home Products Sales Contact Us ' + address + ' Sales: sales@workshop-tools.de',
  ]) {
    for (const quote of [page, address, 'Dubai'])
      assert.ok(readerShowsCountry('UAE', quote, page), page + ' / ' + quote);
  }
  assert.equal(readerShowsCountry('UAE', address, 'We ship to ' + address), false);
  assert.equal(readerShowsCountry('UAE', 'Dubai', 'We lack an office in Dubai. Tel: 123456789'), false);
  assert.equal(readerShowsCountry('UAE', 'offices in Dubai', 'We have 0 offices in Dubai.'), false);
});

test('a place inside a departure, closure, denial or sales list cannot be clipped into proof', () => {
  for (const statement of [
    'We moved out of Dubai.', 'Our Dubai office has shut down.', 'We only make sales in Dubai.',
    'We have no branches in Abu Dhabi, Dubai or Sharjah.', 'We ship only to Oman, Dubai and Qatar.',
    'Dubai is only a sales territory.', 'Our office moved from Dubai to Doha.',
    'We left Dubai last year.', 'Dubai, Sharjah and Abu Dhabi are sales territories only.',
    'We have withdrawn from Dubai.', 'Our branch in Dubai has permanently closed.',
    'We ended operations in Dubai.', 'Our Dubai offices were shuttered.',
    'Our Dubai branch is no longer open.', 'The closure of our Dubai office was announced.',
    'We do not have offices in Doha, Muscat, Riyadh, Manama, Kuwait City or Dubai.',
  ]) {
    assert.equal(readerShowsCountry('UAE', statement), false, statement);
    assert.equal(readerShowsCountry('UAE', 'Dubai', statement), false, statement);
  }
  const list = 'Muscat, Doha, '.repeat(50);
  assert.equal(readerShowsCountry('UAE', 'Dubai', 'We have no offices in ' + list + 'or Dubai.'), false);
  assert.equal(readerShowsCountry('UAE', 'Dubai', 'Dubai, ' + list + 'and Paris are sales territories.'), false);
  assert.ok(readerShowsCountry('UAE', 'Dubai', 'We left Dubai. Our office is now in Dubai.'));
  assert.ok(readerShowsCountry('UAE', 'Dubai', 'We ship to Oman, but our office is in Dubai.'));
  assert.ok(readerShowsCountry('UAE', 'Sales Office No. A12, Dubai'));
});

test('reader requires affirmative premises, including when a sales or denial clause names the city', () => {
  for (const quote of [
    'We have no offices in Dubai.', 'We have no presence in the UAE.',
    'We distribute to Dubai from Paris.', 'We are not based in Dubai.',
    "Our headquarters aren’t in the UAE.", 'We no longer have a branch in Dubai.',
    'Our Dubai office is closed.', 'Distribution across the UAE.', 'We target Dubai.',
    'Do we have offices in Dubai?', 'Our products reach the UAE.',
  ]) assert.equal(readerShowsCountry('UAE', quote), false, quote);
  for (const quote of ['Our office is in Dubai.', 'Office No. 22, Dubai', 'Dubai, UAE',
    'We have no offices in France. Our headquarters are in Dubai.'])
    assert.equal(readerShowsCountry('UAE', quote), true, quote);
});

test('reader needs complete name tokens and local evidence independent of sales territories', () => {
  assert.equal(readerNamesCompany('X Plus', 'We offer Max Plus tools.'), false);
  assert.equal(readerNamesCompany('X Plus', 'X PlusOne sells tools.'), false);
  assert.equal(readerNamesCompany('Green Bay Tools LLC', 'Green Bay Rentals'), false);
  assert.equal(readerNamesCompany('Al Noor Trading L.L.C.', 'Alnoor Trading FZE'), true);
  assert.equal(readerNamesCompany('النور للتجارة ذ.م.م', 'شركة النور للتجارة'), true);
});

test('reader separates an actual branch address from a market or a foreign head office', () => {
  for (const quote of [
    'We supply the UAE market from France.',
    'Our head office is in Paris and we serve Dubai.',
    'Serving clients throughout Dubai from Paris.',
    'We sell to the UAE.',
    'Head office in Paris | Dubai, UAE',
    'Our head office is in Paris, serving Dubai.',
    'We supply Dubai and Abu Dhabi.',
  ])
    assert.equal(readerShowsCountry('UAE', quote), false, quote);
  for (const quote of [
    'Head office in France | Office 8, Green Tower, Dubai, UAE',
    'Our head office is in Paris. Branch address: 27 Sheikh Zayed Road, Dubai.',
    'Dubai, Office 14, Bay Tower | Head office in Oman',
  ])
    assert.equal(readerShowsCountry('UAE', quote), true, quote);
});

test('a reader may quote an ordinary address, but not a market', () => {
  const uae = 'United Arab Emirates';
  for (const quote of [
    '33rd Floor, Aspect Towers, Business Bay, Dubai, UAE',
    'Showroom 4, Industrial Area 4, P.O. Box 28551, Sharjah',
    'Building A, Office 2, M9 Mussafah',
    'دبي، مدينة دبي الطبية',
    'Jebal Ali, Industrial Area 3 U.A.E',
    'Our team is based at Dubai Airport Free Zone and supports customers across the UAE.',
    'Dubai, UAE | Muscat, Oman',
    'Head office in Dubai, UAE. We ship to France.',
    'We ship to Oman but are based in Dubai.',
  ])
    assert.equal(readerShowsCountry(uae, quote), true, quote);
  for (const quote of [
    'We ship to Dubai and Oman',
    'We are based in France and ship to Dubai.',
    'We ship to Dubai. Our head office is in France.',
    'Dubai, UAE | Head office: Muscat, Oman',
    'Headquartered in France with offices in Dubai, UAE.',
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
  for (const domain of ['xplus.de', 'shop.xplus.co.uk', 'xplus.technology/contact', 'shop.de/xplus'])
    assert.equal(readerNamesCompany('X Plus', 'Visit ' + domain + '.'), false, domain);
  assert.equal(readerNamesCompany('Harbour Pumps', 'Harbour Valves makes valves'), false);
  assert.equal(readerNamesCompany('Kps', 'We fix kpsonal items'), false);
});

test('plain address lines from real company pages still prove the country', () => {
  for (const [country, line] of [
    ['United Arab Emirates', 'O-14 Base - Business Bay Dubai, United Arab Emirates'],
    ['United Arab Emirates', 'Contact Eqarat Asset Management Wafi Residence P.O.Box: 7553 Dubai, UAE'],
    ['United Arab Emirates', 'Sheikh Omar Bin Zayed Building, Opp. Abu Dhabi Mall, Abu Dhabi-UAE.'],
    ['United Arab Emirates', 'Where are you located? Opposite Burj Al Arab, Dubai.'],
    ['Oman', 'Azyan Telecom Building, Complex 130 Knowledge Oasis Muscat Sultanate of Oman'],
    ['Saudi Arabia', '6530 Al Qamra Ar Rahmaniyah Riyadh, KSA'],
  ]) assert.ok(readerShowsCountry(country, line), line);
  // A menu word further back on the page does not deny the address.
  const page = 'Home No Smoking Policy About Us Contact Our office: O-14 Base - Business Bay Dubai, United Arab Emirates';
  assert.ok(readerShowsCountry('United Arab Emirates', 'O-14 Base - Business Bay Dubai, United Arab Emirates', page));
  assert.equal(readerShowsCountry('United Arab Emirates', 'offices in Dubai', 'We have no offices in Dubai.'), false);
});

test('plans and project work elsewhere do not prove where a company is', () => {
  for (const quote of ['Upcoming branch: Dubai, UAE', 'Coming to Dubai, UAE in 2027', 'Projects in Dubai, UAE'])
    assert.equal(readerShowsCountry('United Arab Emirates', quote), false, quote);
  for (const quote of ['SCAN POWER PROJECTS L.L.C Dubai - U.A.E',
    'Coming from Dubai Trade Center round about take Zabeel 2 exit towards Business Bay.'])
    assert.ok(readerShowsCountry('United Arab Emirates', quote), quote);
});

test('an address line among other offices on a contact page still proves its own country', () => {
  const page = 'Our Clients Global Leaders in Broadcast & Communication Infrastructure Dubai Office Example Wireless LLC 213 Al Shafar Building 7, Al Wasl Road, Dubai +971 4 344 5008 UK Office Example Europe Ltd Townsend Gate, London NEW DELHI 10th Floor, Example House, New Delhi, India ABU DHABI Office number 1, 34th Floor, Sky Tower, Shams Al Reem Island, Abu Dhabi MOSCOW Building 2, Example Street 17';
  assert.equal(readerShowsCountry('United Arab Emirates', '213 Al Shafar Building 7, Al Wasl Road, Dubai', page), true);
  assert.equal(readerShowsCountry('United Arab Emirates', 'ABU DHABI Office number 1, 34th Floor, Sky Tower, Shams Al Reem Island, Abu Dhabi', page), true);
  assert.equal(readerShowsCountry('United Arab Emirates', '213 Al Shafar Building 7, Al Wasl Road, Dubai', 'We do not have an office at 213 Al Shafar Building 7, Al Wasl Road, Dubai.'), false);
});
