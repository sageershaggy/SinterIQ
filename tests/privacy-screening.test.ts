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
  'first. last@acme.example',
  'first.last @ acme. example',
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
  'Ja\u00adne Do\u00ade',
  'Ja\u2060ne Do\u2060e',
  'Ja\u{e0001}ne Doe',
  'Jos&eacute; &Aacute;vila',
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

test('form separators in a phone query redact the original value only', () => {
  const prefix = 'https://firm.example/?ref=C%2B%2B&phone=';
  for (const value of [
    '212+555+0149', '212%2B555%2b0149', '%32%31%32+555%20%30%31%34%39',
    '212%252B555%252B0149', '212%20555+0149', '%2B1+212++555+0149',
    '212+-+555+-+0149', '212+%2D%20555%20-+0149', '%2B1+(212)+-+555+-+0149',
    '212+%E2%80%93+555+%E2%80%93+0149',
  ]) {
    assert.equal(providerScreen()(prefix + value + '&lang=en'), prefix + mask + '&lang=en');
  }
  assert.equal(providerScreen()('?q=sam+tag%40firm.example&ref=C++'), '?q=' + mask + '&ref=C++');
  const message = '?message=call%20our+office+212+-+555+-+0149&lang=en';
  assert.equal(providerScreen()(message), '?message=call%20our+office+' + mask + '&lang=en');
  for (const prefix of ['?q=R%26D+', '?q=desk%232+', '?q=office%3F+', '?q=office?+']) {
    assert.equal(providerScreen()(prefix + '212+-+555+-+0149&lang=en'), prefix + mask + '&lang=en');
  }
});

test('saved literals in form values redact their exact original spans and leave other plus signs intact', () => {
  const hide = providerScreen({ ...privacy, literals: ['42 Foundry Lane', 'C++', '9 Marktstraße'] });
  const prefix = '📍 https://firm.example/C+Tools?ref=A+B&amp;destination=R%26D%23HQ+';
  const suffix = '+London&lang=en#42+Foundry+Lane';
  for (const value of ['42+Foundry+Lane', '42%2bFoundry%20LANE', '%34%32++Foundry%252BLane', '9+Marktstra%C3%9Fe']) {
    const originals: string[] = [];
    assert.equal(hide(prefix + value + suffix, (part) => {
      originals.push(part);
      return mask;
    }), prefix + mask + suffix);
    assert.deepEqual(originals, [value]);
  }
  assert.equal(hide('?q=C%2B%2B&memo=private+memo'), '?q=' + mask + '&memo=' + mask);
  const other = '42+Foundry+Lane https://firm.example/42+Foundry+Lane?ref=A+B 42+Foundry+Lane';
  assert.equal(hide(other), other);
});

test('decode names in URL hosts and query fields, keeping surname-only company hosts', () => {
  for (const host of ['janedoe.example', 'jane-doe.com', 'jane%2Ddoe.example'])
    assert.equal(screen('https://' + host + '/about').includes(mask), true, host);
  for (const query of ['?who%3DJane', '?Jane&ok=1', '?Jane=1', '?who%253DJane', '?name=Jane']) {
    const raw = 'https://acme.example/' + query;
    assert.equal(screen(raw), raw.replace('Jane', mask));
  }
  assert.equal(screen('https://weber.de/team'), 'https://weber.de/team');
  const key = providerScreen({ ...privacy, names: ['Type Smith'] });
  assert.equal(key('https://acme.example/?type=meeting'), 'https://acme.example/?type=meeting');
  assert.equal(key('https://acme.example/?type%3Dmeeting'), 'https://acme.example/?' + mask + '%3Dmeeting');
  assert.equal(key('https://acme.example/?who%3Dtype=1'), 'https://acme.example/?who%3D' + mask + '=1');
});

test('fold sharp s in either direction and recognize names without honorifics', () => {
  const clean = providerScreen({
    ...privacy,
    names: ['Hans Groß', 'Dr. Hannah Weber'],
  });
  assert.equal(clean('Contact HANS GROSS at https://acme.example/team/hansgross'),
    'Contact ' + mask + ' at https://acme.example/team/' + mask);
  assert.equal(clean('https://acme.example/team/hannahweber'), 'https://acme.example/team/' + mask);
  assert.equal(providerScreen({ ...privacy, names: ['Hans Gross'] })('Hans Groß'), mask);

  const stacked = providerScreen({
    ...privacy,
    names: ['Prof. Dr. Hannah Weber', 'Herr Dr. Hans Groß', 'Frau Prof. Dr. Clara Klein'],
  });
  for (const [input, expected] of [
    ['https://acme.example/team/hannahweber', 'https://acme.example/team/' + mask],
    ['https://acme.example/team/hansgross', 'https://acme.example/team/' + mask],
    ['https://hannahweber.de/about', 'https://' + mask + '.de/about'],
    ['https://hannah-weber.de/about', 'https://' + mask + '.de/about'],
    ['Contact hannahweber directly', 'Contact ' + mask + ' directly'],
    ['https://claraklein.de/team/claraklein', 'https://' + mask + '.de/team/' + mask],
  ] as const) {
    assert.equal(stacked(input), expected, input);
  }
});

test('email redaction never crosses newlines or swallows prose and redacts spaced multi-label domains', async () => {
  for (const [input, expected] of [
    ['We are interested.\n\nsales@acme.example', 'We are interested.\n\n' + mask],
    ['We are interested.\nsales@acme.example', 'We are interested.\n' + mask],
    ['Please send details. alice@acme.example', 'Please send details. ' + mask],
    ['Interested. sales@acme.example', 'Interested. ' + mask],
    ['Email first.last@sub.acme. co. uk for help', 'Email ' + mask + ' for help'],
    ['Email first.last@sub. acme. co. uk for help', 'Email ' + mask + ' for help'],
    ['Reach desk@acme. Support is open.', 'Reach ' + mask + '. Support is open.'],
    ['Reach desk@acme.\nSupport is open.', 'Reach ' + mask + '.\nSupport is open.'],
    ['Reach first.\nlast@acme.example', 'Reach first.\n' + mask],
    ['Reach desk@acme.example. http://acme.example', 'Reach ' + mask + '. http://acme.example'],
    ['Contact: first. last@acme.example', 'Contact: ' + mask],
    ['J. Doe@acme.example', mask],
    ['Contact us at first . last @ sub . acme . co . uk today', 'Contact us at ' + mask + ' today'],
    ['Hello, thanks. alice@acme.example', 'Hello, thanks. ' + mask],
    ['Reach desk@acme\n.example', 'Reach ' + mask + '\n.example'],
    ['Director: Jane Doe. jane@acme.example', 'Director: ' + mask + '. ' + mask],
  ] as const) {
    assert.equal(screen(input), expected, input);
  }

  let sentPages: Array<{ text: string }> = [];
  const res = await researchMissing({
    config,
    findContacts: true,
    lead: { name: 'Acme Pumps Ltd', website: 'https://acme.example' } as Lead,
    fetchPage: async (url) => ({
      url,
      truncated: false,
      content: 'Acme Pumps Ltd manufactures industrial pumps in Munich. Director: Jane Doe. jane@acme.example',
    }),
    generate: async (_, _system, input) => {
      sentPages = (input as { pages: Array<{ text: string }> }).pages;
      return {
        fields: [],
        contacts: [
          {
            name: '[C1]',
            role: 'Director',
            email: '[C2]',
            phone: '',
            profile_url: '',
            evidence: 'Director: [C1].',
            page_url: 'https://acme.example/',
          },
        ],
        facts: [],
        notes: [],
      };
    },
  });
  assert.equal(
    sentPages[0]?.text,
    'Acme Pumps Ltd manufactures industrial pumps in Munich. Director: [C1]. [C2]',
  );
  assert.equal(res.contacts?.length, 1);
  assert.equal(res.contacts?.[0]?.name, 'Jane Doe');
});

test('match known short numbers across digit scripts and separators', () => {
  for (const phone of ['12345', '１２３４５', '١٢٣٤٥']) {
    const clean = providerScreen({ ...privacy, phones: [phone] });
    for (const written of ['123·45', '１２３—４５', '١٢٣·٤٥', '१२३‑४५'])
      assert.equal(clean('Ext ' + written), 'Ext ' + mask);
  }
});

test('initials do not match inside ordinary text and links', () => {
  const clean = providerScreen({ ...privacy, names: ['A. Li', 'I. N.'] });
  const raw = 'A specialist in sales https://cal.com/specialist/intro';
  assert.equal(clean(raw), raw);
  assert.equal(clean('A. Li and I. N'), mask + ' and ' + mask);
});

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
  'https://cal.com/acme/book?type=intro',
  'https://cal.com/specialist/intro',
  'https://us06web.zoom.us/j/84512345678',
  'https://calendar.example/book?date=2026-12-15&lang=fr',
  'https://cal.example/schedule?offer=demo&time=10%3A00',
  'https://example.org/caf%C3%A9?return=%2Fhome%3Fa%3Db',
]) {
  test('keep safe booking link ' + booking_link, () => {
    const contacts = {
      ...privacy, names: [...privacy.names, 'Jane Advisory', 'Mark Demo', 'Will Intro', 'A. Li', 'I. N.'],
    };
    assert.deepEqual(screenDraftInput({ booking_link }, contacts), { booking_link });
  });
}

test('booking link exemption is limited to validated top-level links', () => {
  const input = { booking_link: 'Jane Doe', nested: { booking_link: 'https://acme.example/Jane' } };
  assert.equal(screenDraftInput(input, privacy).booking_link, mask);
  assert.equal(screenDraftInput(input, privacy).nested.booking_link, 'https://acme.example/' + mask);
});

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
  'Regards,\nAlex Miller\nVP Sales\n12 Main St.\nPlease consider the environment before printing.',
  'Regards,\nAlex Miller\nVP Sales\nThis message is confidential. Please delete it if received in error.',
  'Thanks,\nJane Doe\nAcme, Inc.\nSan Francisco, CA 94105',
  'Thanks,\nJane Doe\nAcme Pumps GmbH\nMunich, Germany\njane@acme.de',
  'Thanks,\nJane Doe\nVP Sales & Marketing\nAcme GmbH',
  'Thanks,\nAlex Miller\nHauptstraße 12\n70173 Stuttgart',
  'Thanks,\nAlex Miller\nDirect: +49 30 1234567',
  'Thanks,\nAlex Miller\nCell: +44 7700 900123\nSales / Marketing Director\nAcme GmbH & Co. KG',
]) {
  test('remove signature ' + JSON.stringify(footer), () => {
    assert.equal(replyBodyForAi('Please send a quote.\n\n' + footer), 'Please send a quote.');
  });
}

test('remove HTML-encoded accented signature after Thanks', () => {
  assert.equal(
    replyBodyForAi('<p>Please send a quote.</p><p>Thanks,<br>Jos&eacute; &Aacute;vila</p>'),
    'Please send a quote.',
  );
});

test('signature checks stay under 100 ms per 10,000-character hostile line', () => {
  for (const line of [
    '@'.repeat(5000) + '.'.repeat(4998) + ' x',
    'a@' + 'a.'.repeat(4998) + ' x',
    '1'.repeat(9998) + ' x',
    'a' + ' '.repeat(9998) + 'x',
  ]) {
    assert.equal(line.length, 10_000);
    const reply = 'Thanks,\n' + line;
    const start = performance.now();
    const result = replyBodyForAi(reply);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 100, `Signature check took ${elapsed.toFixed(1)} ms`);
    assert.equal(result, reply);
  }
});

test('short answers after Thanks survive signature detection', () => {
  for (const answer of [
    'June 15', '15 June', '2027-06-15', 'Monday and Tuesday', 'Friday', 'Next Monday',
    'Yes', 'No', 'YES', 'No Thanks', 'Interested', 'Not Interested', 'Available',
  ]) {
    const reply = 'Thanks,\n' + answer;
    assert.equal(replyBodyForAi(reply), reply, answer);
    assert.equal(replyBodyForAi(reply + '\nRegards,\nJane Doe'), reply, answer);
  }
  for (const signature of ['Jane Doe', 'Jane Doe\nEmail: jane.doe+work@eu.acme.example']) {
    assert.equal(replyBodyForAi('Sounds good.\nThanks,\n' + signature), 'Sounds good.');
  }
});

test('thanks followed by a name or title and a real answer stays in the reply', () => {
  const answer = 'Thanks,\nDirector declined the quote';
  assert.equal(replyBodyForAi(answer), answer);
  for (const line of ['Jane', 'Director']) {
    const reply = 'Thanks,\n' + line + '\nNot interested right now, we already signed a 3-year contract.';
    assert.equal(replyBodyForAi(reply), reply);
    const budget = 'Thanks,\n' + line + '\nOur budget is 500 dollars.';
    assert.equal(replyBodyForAi(budget), budget);
  }
  for (const kept of [
    'Thanks,\nJane\nInterested.',
    'Thanks,\nJane\nNo.',
    'Thanks,\nJane\nSend to jane@acme.de',
    'We got your note.\n\nThanks,\nJane\nNot interested right now, we already signed a 3-year contract.',
  ]) {
    assert.equal(replyBodyForAi(kept), kept, kept);
  }
});

const config = {
  provider: 'gemini',
  preset: 'gemini',
  model: 'test',
  api_key: 'fake',
  base_url: '',
  source: 'test',
} as const;

test('HTML named accents cannot reach reply classification', async () => {
  let sent = '';
  await classifyReplyWithAi({
    aiConfig: config,
    generate: async (_, _system, input) => {
      sent = JSON.stringify(input);
      return { category: 'QUESTION', summary: 'Asks about pricing.' };
    },
  }, {
    privacy, subject: 'Pricing', company: 'Acme', project_name: 'Demo', received_at: '2026-12-18',
    body: '<p>Please send pricing for Jos&eacute; &Aacute;vila.</p>',
  });
  assert.match(sent, /Please send pricing for \[redacted\]/);
  assert.doesNotMatch(sent, /Jos|vila|acute/);
});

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
