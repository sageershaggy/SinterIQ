import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerScreen, screenDraftInput } from '../server/email-projection';
import { classifyReplyWithAi, replyBodyForAi } from '../server/reply-intelligence';
import { researchMissing } from '../server/enrich';
import type { Lead } from '../shared/types';

const privacy = {
  names: [
    'Jane Doe',
    'José Ávila',
    'Will Offer',
    'Meeting Question',
    'Formal High',
    'Hannah Weber',
  ],
  phones: ['12345'],
  notes: 'Privaté memo',
};
const screen = providerScreen(privacy);
const mask = '[redacted]';

for (const raw of [
  'person@acme.example',
  'person%40acme.example',
  'person%2540acme.example',
  'person%252540acme.example',
  'person&#64;acme.example',
  'person&#x040;acme.example',
  'person&commat;acme&period;example',
  'person&amp;#64;acme.example',
  'person＠acme．example',
  'person%EF%BC%A0acme.example',
  'person+tag @ acme.example',
  'person %40 acme.example',
  'person \n@\t acme.example',
  'person&nbsp;@&nbsp;acme.example',
  'first . last @ acme . example',
  'mailto:person%40acme.example',
  '+49 (0)30/123 456',
  '+44 7700 123456',
  '+1 (202) 555-0123',
  '＋８１ ３ １２３４ ５６７８',
  '+33 1 23 45 67 89',
  '+ 91 98765 43210',
  '%2B49%2030%205550199',
  '0041 44 555 01 23',
  '٠١٢٣٤٥٦٧٨٩',
  '123/45',
  'tel:+14155550100',
  'JANE DOE',
  'jaNe\ndOE',
  'Jane\r\n  Doe',
  'Jane%20Doe',
  'Jane+Doe',
  'Jane_Doe',
  'janedoe',
  'Ja\u200bne Doe',
  'Jose\u0301 A\u0301vila',
  'JOSE AVILA',
  'Jos%C3%A9%20%C3%81vila',
  'Jose%CC%81%20A%CC%81vila',
  'Ｊｏｓｅ Ａｖｉｌａ',
  'Jose\u0301',
  'PrivAte\nMEMO',
  'private%20memo',
  'https://linkedin.com/in/private-user',
]) {
  test('mask original span of ' + JSON.stringify(raw), () => {
    const prefix = '📌 Cafe\u0301 | ';
    const suffix = ', next Café.';
    assert.equal(screen(prefix + raw + suffix), prefix + mask + suffix);
    const originals: string[] = [];
    screen(prefix + raw + suffix, (original) => {
      originals.push(original);
      return mask;
    });
    assert.deepEqual(originals, [raw]);
  });
}

test('a sentence after a published address is still available for a citation', () => {
  assert.equal(
    screen('desk@acme.example. Support: help%40acme.example'),
    mask + '. Support: ' + mask,
  );
});

for (const part of [
  'Jane%20Doe',
  'jAnE%2520dOE',
  'Jane-Doe',
  'Jane+Doe',
  'jane.doe',
  'janedoe',
  'Jane',
  'Jos%C3%A9%20%C3%81vila',
  'Jose%CC%81%20A%CC%81vila',
  'someone%2540acme.example',
  '%2B44%207700%20123456',
]) {
  test('screen URL path and query value ' + part, () => {
    const path = 'https://acme.example/team/';
    const query = '?ref=abc%26def&who=';
    assert.equal(
      screen(path + part + query + part + '&ok=1'),
      path + mask + query + mask + '&ok=1',
    );
  });
}

for (const booking_link of [
  'https://offer.example/book%20meeting?token=a%26b',
  'https://cal.com/advisory/intro',
  'https://calendar.example/book?date=2026-12-15&lang=fr',
  'https://cal.example/schedule?offer=demo&time=10%3A00',
  'https://example.org/caf%C3%A9?return=%2Fhome%3Fa%3Db',
]) {
  test('keep safe booking link ' + booking_link, () => {
    assert.deepEqual(screenDraftInput({ booking_link }, privacy), { booking_link });
  });
}

for (const field of [
  { key: 'offer' },
  { question_key: 'will_offer' },
  { angle: 'meeting' },
  { reply_category: 'QUESTION' },
  { greeting_style: 'formal' },
  { fit_band: 'HIGH' },
  { source: 'offer' },
  { merge_fields: ['will', 'offer', 'meeting'] },
]) {
  test('keep structured values ' + JSON.stringify(field), () => {
    assert.deepEqual(screenDraftInput({ ...field, text: 'Will Offer' }, privacy), {
      ...field,
      text: mask,
    });
  });
}

for (const footer of [
  'Regards,\nJane Doe\nSales Director\n123 Main Street\nAcme Inc.',
  'Thanks,\nJane Doe\nManaging Director\n12 Main St.\nAcme Inc.',
  'Best regards, Jane Doe\nCEO\nAcme Ltd.\n12 South Rd.',
  'Sincerely,\nJane Doe\nHead of Sales\nAcme Inc.\n555 King St.',
  'Kind regards,\r\nJane Doe\r\nVP\r\n1 Main St.\r\nAcme Inc.',
  'Cheers!\nJane Doe\nDirector\nAcme Inc.\nhttps://example.org',
  'Jane Doe\nSales Manager\nAcme Inc.\n42 Third Street',
  '--\nJane Doe\nCEO\nAcme Inc.',
  'Sent from my phone',
]) {
  test('remove signature ' + JSON.stringify(footer), () => {
    assert.equal(replyBodyForAi('Please send a quote.\n\n' + footer), 'Please send a quote.');
  });
}

const config = {
  provider: 'gemini',
  preset: 'gemini',
  model: 'test',
  api_key: 'fake',
  base_url: '',
  source: 'test',
} as const;

test('reply classification screens the whole new message before truncation', async () => {
  let sent = '';
  await classifyReplyWithAi(
    {
      aiConfig: config,
      generate: async (_, _system, input) => {
        sent = JSON.stringify(input);
        return { category: 'QUESTION', summary: 'Asks about pricing.' };
      },
    },
    {
      privacy,
      subject: 'https://acme.example/?who=Jane%20Doe',
      body: 'Thanks,\nPlease send pricing for Jose\u0301 A\u0301vila.\nRegards,\nJane Doe\nDirector\n12 Main St.\nAcme Inc.',
      company: 'Hannah Weber',
      project_name: 'Demo',
      received_at: '2026-12-18',
    },
  );
  assert.match(sent, /Please send pricing/);
  assert.doesNotMatch(sent, /Jane|Doe|Jose|vila|Hannah|Weber|Director|Main|Acme Inc/);
});

for (const findContacts of [true, false]) {
  test('person name stays out of employer excerpts, findContacts=' + findContacts, async () => {
    let sent = '';
    const result = await researchMissing({
      config,
      findContacts,
      lead: { name: 'Hannah Weber', website: '', contact_email: 'person@employer.example' } as Lead,
      fetchPage: async (url) => ({
        url,
        truncated: false,
        content:
          'Meet Hannah Weber at our trade show. Read https://employer.example/team/Hannah%20Weber.',
      }),
      generate: async (_, _system, input) => {
        sent = JSON.stringify(input);
        return { fields: [] };
      },
    });
    assert.equal(result.person_record, true);
    assert.match(sent, /trade show/);
    assert.doesNotMatch(sent, /Hannah|Weber/i);
  });
}
