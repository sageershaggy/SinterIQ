import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { UnsentTimeout } from '../server/network';
import {
  createDriveClient,
  parseServiceAccountKey,
  type DriveTransport,
} from '../server/lead-library-drive';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const email = 'library@example.org';
const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const key = JSON.stringify({
  type: 'service_account',
  client_email: email,
  private_key: pem,
  token_uri: 'https://other.example/token',
});
const account = parseServiceAccountKey(key);
const oauth = 'https://oauth2.googleapis.com/token';
const files = 'https://www.googleapis.com/drive/v3/files';
function json(data: unknown, status = 200) {
  return { status, text: JSON.stringify(data), contentType: 'application/json', url: '' };
}
const token = json({ access_token: 'read-only', expires_in: 3600 });
const unused = async (): Promise<never> => {
  throw new Error('Unexpected stream');
};

test('transient token and listing failures retry without exposing provider text', async () => {
  const waits: number[] = [];
  let exchanges = 0;
  let listings = 0;
  const client = createDriveClient(
    {
      stream: unused,
      async request(url) {
        if (url === oauth) return exchanges++ ? token : json({}, 503);
        if (!listings++)
          return json({ error: { message: key, errors: [{ reason: 'rateLimitExceeded' }] } }, 403);
        return json({ files: [] });
      },
    },
    Date.now,
    async (ms) => {
      waits.push(ms);
    },
  );
  assert.deepEqual(await client.forKey(account).listFolder('root'), []);
  assert.equal(exchanges, 2);
  assert.equal(listings, 2);
  assert.equal(waits.length, 2);
});

test('DNS, reset and pre-header socket failures retry within the same file deadline', async () => {
  const waits: number[] = [];
  const deadlines: (number | undefined)[] = [];
  let now = 1000;
  let streams = 0;
  let exchanges = 0;
  let metadata = 0;
  const drive = createDriveClient(
    {
      async request(url, options) {
        deadlines.push(options?.deadline);
        if (url === oauth) {
          if (!exchanges++) throw new UnsentTimeout('DNS lookup timed out.');
          return token;
        }
        if (!metadata++) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
        return json({ id: 'abc', name: 'abc.csv' });
      },
      async stream(url, options) {
        deadlines.push(options?.deadline);
        assert.equal(options?.headers?.Range, 'bytes=4-');
        if (!streams++) throw new Error('socket hang up');
        return {
          status: 206,
          headers: { 'content-range': 'bytes 4-7/8' },
          body: Readable.from(['tail']),
        };
      },
    },
    () => now,
    async (ms) => {
      waits.push(ms);
      now += ms;
    },
  ).forKey(account);
  const deadline = 10000;
  await drive.getMetadata('abc', { deadline });
  assert.equal(await text(await drive.streamFile('abc', { deadline, offset: 4 })), 'tail');
  assert.deepEqual(deadlines, Array(6).fill(deadline));
  assert.equal(waits.length, 3);
  assert.ok(waits[0] >= 500 && waits[1] >= 1000 && waits[2] >= 500);
});

test('pre-header failures respect deadline, cancellation, attempt limit and permanent errors', async () => {
  for (const mode of ['timeout', 'cancel', 'retry', 'permanent']) {
    const controller = new AbortController();
    let attempts = 0;
    const drive = createDriveClient(
      {
        async request() {
          return token;
        },
        async stream() {
          attempts++;
          if (mode === 'cancel') controller.abort();
          throw Object.assign(new Error('private'), {
            code: mode === 'permanent' ? 'CERT_HAS_EXPIRED' : 'EAI_AGAIN',
          });
        },
      },
      () => 0,
      async () => {},
    ).forKey(account);
    await assert.rejects(
      drive.streamFile('abc', {
        signal: controller.signal,
        deadline: mode === 'timeout' ? 499 : 10000,
      }),
      mode === 'timeout' ? /timed out/ : mode === 'cancel' ? /cancelled/ : /could not be reached/,
    );
    assert.equal(attempts, mode === 'retry' ? 4 : 1);
  }
});

test('only a service account with RSA PEM is accepted, without echoing invalid keys', () => {
  assert.deepEqual(account, { clientEmail: email, privateKey: pem });
  for (const invalid of [
    key.slice(1),
    key.replace('service_account', 'other'),
    key.replace(email, 'bad'),
    key.replace('PRIVATE KEY', 'INVALID'),
  ]) {
    assert.throws(
      () => parseServiceAccountKey(invalid),
      (err: Error) =>
        !err.message.includes(invalid) &&
        !err.message.includes(pem.slice(40, 90)) &&
        /JSON key/.test(err.message),
    );
  }
});

test('RS256 assertion, early refresh, per-key cache, forget and one 401 retry', async () => {
  let now = 1_800_000_000_000;
  let rejected = 0;
  const assertions: string[] = [];
  const headers: string[] = [];
  const client = createDriveClient(
    {
      stream: unused,
      async request(url, opts) {
        assert.equal(opts?.followRedirects, false);
        if (url === oauth) {
          assert.equal(opts.method, 'POST');
          const params = new URLSearchParams(opts.body);
          assert.equal(params.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
          assertions.push(params.get('assertion')!);
          return json({ access_token: 'token' + assertions.length, expires_in: 3600 });
        }
        assert.ok(url.startsWith(files + '?'));
        headers.push(opts.headers!.Authorization);
        return rejected-- > 0 ? json({}, 401) : json({ files: [] });
      },
    },
    () => now,
  );
  const drive = client.forKey(account);
  const list = () => drive.listFolder('root');
  await list();
  const [header, payload, signature] = assertions[0].split('.');
  const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64url').toString());
  assert.equal(decode(header).alg, 'RS256');
  assert.ok(
    verify(
      'RSA-SHA256',
      Buffer.from(header + '.' + payload),
      pair.publicKey,
      Buffer.from(signature, 'base64url'),
    ),
  );
  const iat = now / 1000 - 60;
  assert.deepEqual(decode(payload), {
    iss: email,
    aud: oauth,
    iat,
    exp: iat + 3600,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
  });
  now += 3299999;
  await client.forKey(account).listFolder('root');
  now++;
  await list();
  await client.forKey({ ...account, clientEmail: 'other@example.org' }).listFolder('root');
  await list();
  client.forget();
  await list();
  rejected = 1;
  await list();
  rejected = 2;
  await assert.rejects(list(), /verify/);
  assert.deepEqual(
    headers,
    [1, 1, 2, 3, 2, 4, 4, 5, 5, 6].map((n) => 'Bearer token' + n),
  );
});

test('paged shared-drive listing, metadata, bounded manifest and exact byte range', async () => {
  const urls: URL[] = [];
  const controller = new AbortController();
  const deadline = Date.now() + 60000;
  let streams = 0;
  const file = { id: 'abc', name: 'one.csv', size: '99', trashed: false };
  const transport: DriveTransport = {
    async request(raw, opts) {
      if (raw === oauth) return token;
      const url = new URL(raw);
      urls.push(url);
      if (url.searchParams.has('q'))
        return json(
          url.searchParams.has('pageToken')
            ? { files: [file] }
            : { files: [], nextPageToken: 'page +2' },
        );
      if (url.searchParams.has('alt')) {
        assert.equal(opts?.maxBytes, 5 * 1024 * 1024);
        return json({ version: 1 });
      }
      return json(file);
    },
    async stream(raw, opts) {
      assert.equal(raw, files + '/abc?alt=media&supportsAllDrives=true');
      assert.deepEqual(opts?.headers, { Range: 'bytes=95-', Authorization: 'Bearer read-only' });
      assert.equal(opts?.deadline, deadline);
      assert.equal(opts.signal, controller.signal);
      assert.equal(opts.maxBytes, 4);
      return {
        status: streams++ ? 200 : 206,
        headers: { 'content-range': 'bytes 95-98/99' },
        body: Readable.from(['tail']),
      };
    },
  };
  const drive = createDriveClient(transport).forKey(account);
  await assert.rejects(drive.listFolder("abc' or '"), /ID/);
  await assert.rejects(drive.getMetadata('../file'), /ID/);
  assert.deepEqual(await drive.listFolder('folder_-'), [file]);
  assert.equal(urls.length, 2);
  assert.deepEqual(Object.fromEntries(urls[1].searchParams), {
    q: "'folder_-' in parents and trashed = false",
    pageSize: '1000',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'nextPageToken,files(id,name,mimeType,size,sha256Checksum,modifiedTime)',
    pageToken: 'page +2',
  });
  assert.deepEqual(await drive.getMetadata('abc'), file);
  assert.equal(
    urls[2].searchParams.get('fields'),
    'id,name,size,sha256Checksum,modifiedTime,trashed',
  );
  assert.equal(await drive.downloadSmall('abc', 10_000_000), '{"version":1}');
  const resume = () =>
    drive.streamFile('abc', { deadline, offset: 95, signal: controller.signal, maxBytes: 4 });
  assert.equal(await text(await resume()), 'tail');
  await assert.rejects(resume(), /resume/);
});

test('Drive errors are screened, retryable errors back off with jitter up to four attempts', async () => {
  for (const [status, reason, message] of [
    [403, 'downloadQuotaExceeded', /limited downloads/],
    [403, 'cannotDownloadAbusiveFile', /flagged/],
    [403, 'insufficientPermissions', /not shared/],
    [403, 'forbidden', /not shared/],
    [404, '', /not shared/],
    [400, 'notFound', /not shared/],
    [302, '', /refused/],
    [403, 'rateLimitExceeded', /busy/],
    [403, 'userRateLimitExceeded', /busy/],
    [429, '', /busy/],
    [503, '', /busy/],
  ] as const) {
    const waits: number[] = [];
    let attempts = 0;
    const drive = createDriveClient(
      {
        async request() {
          return token;
        },
        async stream(url) {
          attempts++;
          assert.ok(!url.includes('acknowledgeAbuse'));
          return {
            status,
            headers: {},
            body: Readable.from([
              JSON.stringify({ error: { message: key, errors: [{ reason }] } }),
            ]),
          };
        },
      },
      Date.now,
      async (ms) => {
        waits.push(ms);
      },
    ).forKey(account);
    await assert.rejects(
      drive.streamFile('abc'),
      (err: Error) => message.test(err.message) && !err.message.includes(key),
    );
    assert.equal(attempts, message.test('busy') ? 4 : 1);
    assert.equal(waits.length, attempts - 1);
    waits.forEach((ms, i) => assert.ok(ms >= 500 * 2 ** i && ms < 500 * 2 ** i + 250));
  }
  const drive = createDriveClient({
    stream: unused,
    async request() {
      throw new Error(key);
    },
  }).forKey(account);
  await assert.rejects(
    drive.listFolder('abc'),
    (err: Error) => !err.message.includes(key) && !err.message.includes(pem.slice(40, 90)),
  );
});
