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

test('nothing the model reads holds a contact detail, while counts and names stay readable', async () => {
  const lines = [
    'Our direct line 4155550123 is open.',
    'In Dubai it is 045550188, or 00971 4 555 0188.',
    'Call us on 2125550147 today.',
    'WhatsApp: 501234567. Telefon 0891234567.',
    'We made 4155559 pumps and 12500000 seals.',
    'Pump model 9876543210 fits part 20047781.',
    'Mobile 2019-2024 range. Call centres answered 1250000 calls. Call before 2027-01-15.',
    'Head of purchasing: Mara Lindt.',
  ];
  const page: Evidence = {
    id: 'E1', kind: 'website', title: 'Ask sam@firm.example', url: 'https://firm.example/', content: lines.join('\n'), captured_at: '2026-12-27T00:00:00Z',
  };
  let sent = '';
  const quote = 'Call us on [redacted] today.';
  const result = await qualify(
    {} as never,
    { project: { name: 'Pumps' }, rubric: { criteria: ['Makes pumps'], exclusions: ['Sells by phone'] } } as never,
    {
      id: 1, project_id: 1, name: 'Firm 1 (sam@firm.example)', website: 'https://firm.example/', city: 'Tel 2125550147',
      country: '', industry: '', employee_count: '1250000',
    } as Lead,
    [page],
    async (_config, _system, input) => {
      sent += JSON.stringify(input);
      return {
        decision: 'QUALIFIED', score: 100, confidence: 90, summary: 'Makes pumps.', blocker: '',
        opportunity: { summary: '', source_ids: [] },
        criteria: [{ criterion: 'C1', outcome: 'MATCH', evidence: 'Makes pumps.', source_ids: ['E1'] }],
        exclusions: [{ criterion: 'X1', outcome: 'MATCH', evidence: 'It sells by phone.', source_ids: ['E1'], trigger_quote: quote }],
        service_fit: [], conflicts: [], gaps: [], next_steps: [],
        outreach: { contact_name: 'Mara Lindt', contact_role: 'Head of purchasing', contact_source_ids: ['E1'], why_qualified: '', call_script: '' },
      };
    },
    {
      contacts: { phones: ['+1 415 555 0123', '+971 4 555 0188'] },
      research: { ran: true, website_found: true, filled: [], checked: ['Wrote to sam@firm.example, phone 2125550147'] },
    },
  );
  assert.doesNotMatch(sent, /sam@|4155550123|45550188|555 0188|2125550147|501234567|0891234567/);
  for (const kept of [lines[4], lines[5], lines[6], lines[7], '"employee_count":"1250000"'])
    assert.ok(sent.includes(kept), kept);
  // The quote is checked against what the model read, so its mark does not undo it.
  assert.equal(result.exclusions[0].outcome, 'MATCH');
  assert.equal(page.content, lines.join('\n'));
});

test('both scoring requests screen the system message, encoded details and repair fields', async () => {
  const requests: string[] = [];
  const rule = 'Makes parts for buyer@firm.de';
  const content = 'Factory switchboard 2125550149, sam%40firm.de, help&#64;firm.de, desk%2540firm.de, info\\u0040firm.de';
  const result = await qualify(
    {} as never,
    { project: { name: 'Ask team@firm.de' }, rubric: { criteria: ['Makes pumps', rule], exclusions: [] } } as never,
    { id: 1, project_id: 1, name: 'Firm', website: '' } as Lead,
    [{ id: 'E1', kind: 'website', title: 'Home', url: '', content, captured_at: '' }],
    async (_config, system, input, options) => {
      requests.push(JSON.stringify({ system, input, options }));
      return {
        decision: 'QUALIFIED', score: 100, confidence: 90, summary: 'Makes pumps.',
        criteria: (requests.length === 1 ? ['C1'] : ['C1', 'C2']).map((criterion) => ({
          criterion, outcome: 'MATCH', evidence: 'Makes pumps.', source_ids: ['E1'],
        })),
        exclusions: [], gaps: [], next_steps: [],
      };
    },
  );
  assert.equal(requests.length, 2);
  assert.match(requests[1], /"missing_rules"/);
  for (const request of requests) assert.doesNotMatch(request, /firm\.de|2125550149/);
  assert.equal(result.criteria[1].criterion, rule);
});

test('a phone suffix alone does not turn a production quantity into a phone', async () => {
  const quantities = 'We make 1235550123 components and 5550123 fittings.';
  const content = quantities + ' Phone 5550123. Also 4155550123 and 0014155550123.';
  let sent = '';
  await assert.rejects(qualify(
    {} as never,
    { project: { name: 'Parts' }, rubric: { criteria: ['Makes parts'], exclusions: [] } } as never,
    { name: 'Firm', website: '' } as Lead,
    [{ id: 'E1', kind: 'website', title: 'Home', url: '', content, captured_at: '' }],
    async (_config, _system, input) => {
      sent = JSON.stringify(input);
      throw new Error('captured');
    },
    { contacts: { phones: ['+1 415 555 0123'] } },
  ), /captured/);
  assert.ok(sent.includes(quantities), sent);
  assert.doesNotMatch(sent, /Phone 5550123|4155550123/);
});

test('scoring screens phone lists, abbreviated labels and form-encoded numbers in evidence', async () => {
  const url = 'https://firm.example/?phone=212+555+0149&model=9876543210';
  const lines = [
    'Telephone: 2125550149, 4155550101, 3105550199. Model 9876543210',
    'T: (212) 555-0149. T: 2125550148. Main (415) 555-0101.',
    'https://firm.example/?phone=212%2B555%2B0149',
    'We made 12500000 seals in 2019-2024. Call before 2027-01-15.',
    'https://firm.example/?ref=646+555+0110',
    'Tel: 2065550149, or 4155550133, and 2125550191. Model 9876543210',
    'Mobile: 2125550111 | 4155550100',
    'Phone numbers: 2125550112, 2125550113',
    'M: 3105550123',
    'https://firm.example/?phone=212+-+555+-+0149',
    'Phone numbers: 2125550110, or 12/05/2026. Part 12345678. Mobile 2019-2024.',
    'https://firm.example/?ref=212+-+555+-+0114',
  ];
  let sent = '';
  await assert.rejects(qualify(
    {} as never,
    { project: { name: 'Parts' }, rubric: { criteria: ['Makes parts'], exclusions: [] } } as never,
    { name: 'Firm', website: '' } as Lead,
    [{ id: 'E1', kind: 'website', title: 'Home', url, content: lines.join('\n'), captured_at: '' }],
    async (_config, _system, input) => {
      sent = JSON.stringify(input);
      throw new Error('captured');
    },
    { contacts: { phones: ['+1 646 555 0110'] } },
  ), /captured/);
  assert.doesNotMatch(sent, /555|0149|0101/);
  assert.ok(sent.includes('?phone=[redacted]&model=9876543210'));
  assert.ok(sent.includes('?ref=[redacted]'));
  assert.ok(sent.includes('Model 9876543210'));
  assert.ok(sent.includes(lines[3]));
  assert.ok(sent.includes('12/05/2026. Part 12345678. Mobile 2019-2024.'));
});

test('scoring masks form addresses and labelled phone lists through extensions and toll-free wording', async () => {
  const lines = [
    'Map https://firm.example/?address=42+Foundry+Lane&ref=C%2B%2B',
    'Phones: 3105550101, 4155550100',
    'Mobile Nos: 4155550177, 4155550166',
    'Mobile phone: 2125550149 & 4155550101',
    'Phone: 2125550149 ext. 24, 4155550101',
    'Call us toll free: 8005550123',
    'Toll-free number: 8005550124',
    'Tel. Nos.: 2125550149 (ext 31) &amp; 4155550191 x42 or 4155550192',
    'Tel: 2125550149 (office), 4155550101 (mobile)',
    'Cell phones: 4155550181, extension 12, and 4155550182',
    'Model 9876543210 and part 12345678. We made 12500000 pumps.',
    'Phone numbers: 4155550178 & 12/05/2026. Mobile 2019-2024. Call before 2027-01-15.',
  ];
  let sent = '';
  await assert.rejects(qualify(
    {} as never,
    { project: { name: 'Parts' }, rubric: { criteria: ['Makes parts'], exclusions: [] } } as never,
    { name: 'Firm', website: '' } as Lead,
    [{ id: 'E1', kind: 'website', title: 'Home', url: '', content: lines.join('\n'), captured_at: '' }],
    async (_config, _system, input) => {
      sent = (input as { evidence: Evidence[] }).evidence[0].content;
      throw new Error('captured');
    },
    { contacts: { phones: ['2125550149'], literals: ['42 Foundry Lane'] } },
  ), /captured/);
  assert.doesNotMatch(sent, /5550|Foundry/);
  assert.doesNotMatch(sent, /ext\.? 24|ext 31|x42|extension 12/);
  assert.ok(sent.includes('?address=[redacted]&ref=C%2B%2B'));
  assert.ok(sent.includes('Model 9876543210 and part 12345678. We made 12500000 pumps.'));
  assert.ok(sent.includes('12/05/2026. Mobile 2019-2024. Call before 2027-01-15.'));
});

test('an address hidden off the page is not a published address', () => {
  const read = publishedHtml(
    '<p>desk@pumps.example</p><p style="left:-9999px">trap@pumps.example</p><dialog>shut@pumps.example</dialog><p style="visibility:hidden">fade@pumps.example</p>',
  );
  assert.match(read, /desk@pumps/);
  assert.doesNotMatch(read, /trap@|shut@|fade@/);
});
