import test from 'node:test';
import assert from 'node:assert/strict';
import { readSite } from '../server/crawl';
import { HttpError } from '../server/validation';

test('readSite retries the home page once after a network failure, but not after a refusal', async () => {
  let calls = 0;
  const flaky = async (url: string) => {
    calls++;
    if (calls === 1) throw new Error('Client network socket disconnected before secure TLS connection was established');
    return { url, title: 'Home', text: 'Home page text', links: [], contact_links: [] } as any;
  };
  const read = await readSite('https://example.org/', flaky, { limit: 0 });
  assert.equal(calls, 2);
  assert.equal(read.pages[0]?.page.url, 'https://example.org/');
  assert.deepEqual(read.failures, []);

  let refused = 0;
  const refusal = async () => { refused++; throw new HttpError(400, 'Website address is outside the allowed crawl.'); };
  const none = await readSite('https://example.org/', refusal, { limit: 0 });
  assert.equal(refused, 1);
  assert.deepEqual(none.failures, ['https://example.org/']);
});
