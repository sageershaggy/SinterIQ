import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import {
  cachedMailDomain,
  mailDomainStatus,
  type MailDomain,
  type MailResolver,
} from '../server/mail-domain';
import { bounceToShow } from '../shared/email';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { BouncedAddress } = await import('../src/BouncedAddress');
const { FirstEmailChecklist } = await import('../src/FirstEmailChecklist');
hooks.deregister();

/** A resolver that never touches the network: records, or the error code DNS gives. */
function resolver(answers: { mx?: string[] | string; a?: string[] | string; aaaa?: string[] | string }) {
  const reply = async <T>(value: string[] | string | undefined, as: (item: string) => T) => {
    if (Array.isArray(value)) return value.map(as);
    throw Object.assign(new Error('dns'), { code: value ?? 'ENODATA' });
  };
  return {
    resolveMx: () => reply(answers.mx, (exchange) => ({ exchange, priority: 0 })),
    resolve4: () => reply(answers.a, (address) => address),
    resolve6: () => reply(answers.aaaa, (address) => address),
  } as unknown as MailResolver;
}

test('a domain accepts no mail only when DNS says so', async () => {
  const cases: Array<[string, Parameters<typeof resolver>[0], MailDomain]> = [
    ['a mail server', { mx: ['mail.pumps.example'] }, 'mx'],
    ['a domain that does not exist', { mx: 'ENOTFOUND', a: 'ENOTFOUND', aaaa: 'ENOTFOUND' }, 'none'],
    ['no mail and no address records', { mx: 'ENODATA', a: 'ENODATA', aaaa: 'ENODATA' }, 'none'],
    ['empty answers', { mx: [], a: [], aaaa: [] }, 'none'],
    ['a null MX', { mx: [''], a: ['192.0.2.1'] }, 'none'],
    ['a null MX written as a dot', { mx: ['.'], a: ['192.0.2.1'] }, 'none'],
    ['an address record only', { a: ['192.0.2.1'] }, 'mx'],
    ['an IPv6 address record only', { aaaa: ['2001:db8::1'] }, 'mx'],
    ['a timeout', { mx: 'ETIMEOUT' }, 'unknown'],
    ['a server failure', { mx: 'ESERVFAIL' }, 'unknown'],
    ['a refused query', { mx: 'EREFUSED' }, 'unknown'],
    ['a failure on the address lookup', { a: 'ESERVFAIL' }, 'unknown'],
    ['a failure on the IPv6 lookup', { aaaa: 'ETIMEOUT' }, 'unknown'],
  ];
  for (const [name, answers, expected] of cases)
    assert.equal(await mailDomainStatus('pumps.example', 1000, resolver(answers)), expected, name);
  const silent = { resolveMx: () => new Promise(() => {}) } as unknown as MailResolver;
  assert.equal(await mailDomainStatus('pumps.example', 20, silent), 'unknown');
});

test('answers are kept for minutes, and a failed lookup only for seconds', async () => {
  let time = 0;
  let asked = 0;
  let status: MailDomain = 'none';
  const check = cachedMailDomain(
    async () => {
      asked++;
      return status;
    },
    () => time,
  );
  assert.deepEqual(await Promise.all([check('Pumps.example'), check('pumps.example')]), [
    'none',
    'none',
  ]);
  assert.equal(asked, 1);
  status = 'unknown';
  time = 6 * 60_000;
  assert.equal(await check('pumps.example'), 'unknown');
  status = 'mx';
  time += 31_000;
  assert.equal(await check('pumps.example'), 'mx');
  assert.equal(asked, 3);
  const broken = cachedMailDomain(async () => {
    throw new Error('resolver crashed');
  });
  assert.equal(await broken('pumps.example'), 'unknown');
});

const bounce = {
  recipient: 'gone@pumps.example',
  source: 'SMTP' as const,
  created_at: '2026-12-23T10:00:00.000Z',
};
const show = (props: Partial<Parameters<typeof BouncedAddress>[0]>) =>
  render(
    h(BouncedAddress, {
      bounce,
      options: [],
      projectId: 1,
      leadId: 2,
      onChoose: () => {},
      ...props,
    }),
  );

test('the composer names the bounced address and offers the saved ones', () => {
  const options = [
    { email: 'buyer@pumps.example', contact_id: 3, name: 'Web Buyer', source_label: 'Typed by a person' },
  ];
  const html = show({ options });
  assert.match(html, /gone@pumps\.example bounced/);
  assert.match(html, /Web Buyer.*buyer@pumps\.example.*Typed by a person.*Use this address/s);

  const none = show({});
  assert.match(none, /No other saved address/);
  assert.match(none, /href="#projects\/1\/leads\/2\/profile"/);
  // A reply goes to the person who wrote.
  assert.doesNotMatch(show({ options, reply: true }), /Use this address|No other saved/);
});

test('review: an empty To still says that the address bounced, once', () => {
  const bounce = (recipient: string) => ({ recipient, source: 'DSN' as const, created_at: '2026-12-01' });
  const offer = {
    to: '',
    bounced: bounce('main@pumps.example'),
    bounces: [bounce('buyer@pumps.example'), bounce('main@pumps.example')],
  };
  const shown = (to: string[], source: typeof offer | null = offer, reply = false) =>
    bounceToShow(source, to, reply)?.recipient;
  assert.equal(shown(['']), 'main@pumps.example');
  assert.equal(shown([''], { ...offer, bounced: null as never }), 'buyer@pumps.example');
  assert.equal(shown(['buyer@pumps.example']), 'buyer@pumps.example');
  assert.equal(shown(['other@pumps.example']), undefined);
  assert.equal(shown(['', 'other@pumps.example']), undefined);
  assert.equal(shown([''], offer, true), undefined);
  assert.equal(shown([''], { ...offer, to: 'other@pumps.example' }), undefined);
  assert.equal(shown([''], null), undefined);
});

test('the email checks name the domain problem, and say nothing when there is none', () => {
  const props = { firstEmail: false, wordCount: 5, problems: [] };
  assert.doesNotMatch(render(h(FirstEmailChecklist, props)), /Recipient address/);
  const html = render(
    h(FirstEmailChecklist, {
      ...props,
      problems: [
        { code: 'MAIL_DOMAIN', severity: 'error', message: 'The domain closed.example does not accept email.' },
      ],
    }),
  );
  assert.match(html, /is-error.*Recipient address.*closed\.example does not accept email/s);
});
