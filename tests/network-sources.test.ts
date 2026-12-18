import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkedUrl } from '../server/network';
import { publicUrl } from '../shared/public-url';

test('M5 source links and outbound URLs enforce the same canonical public host checks', () => {
  for (const raw of [
    'https://fresh.INTERNAL./about',
    'https://localhost.',
    'http://local.',
    'http://foo.local..',
    'http://bad.test.',
    'https://a.invalid.',
    'http://127.0.0.1.',
    'http://10.0.0.4',
    'http://[::1]',
    'https://[fc00::1]',
    'http://[::ffff:127.0.0.1]',
    'https://user:pass@public.example',
    'ftp://public.example',
    'javascript:alert(1)',
    'https://public.example:9090',
    'https://public.example:80',
  ]) {
    assert.throws(() => checkedUrl(raw), raw);
    assert.equal(publicUrl(raw), null, raw);
  }
  assert.equal(checkedUrl('https://PUBLIC.example./about').hostname, 'public.example');
});
