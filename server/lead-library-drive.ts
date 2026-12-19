import { createHash, createPrivateKey, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  publicRequest,
  publicStream,
  UnsentTimeout,
  type NetworkResponse,
  type StreamResponse,
} from './network';

const tokenUrl = 'https://oauth2.googleapis.com/token';
const filesUrl = 'https://www.googleapis.com/drive/v3/files';
const folderMime = 'application/vnd.google-apps.folder';
export const manifestLimit = 5 * 1024 * 1024;
export const csvLimit = 1024 * 1024 * 1024;
export const driveId = /^[A-Za-z0-9_-]{1,256}$/;
const keyError = 'Paste a valid Google service account JSON key with an RSA private key.';
const signInError = 'Google could not verify the service account. Check the key and try again.';
const unavailable = 'Google Drive could not be reached. Try again later.';
const invalidResponse = 'Google Drive returned an unreadable response. Try again later.';
const missing = 'The Lead Library folder is not shared with the service account, or it was moved.';

// Only these fixed messages may be shown in settings. Never pass through provider or crypto errors.
export class LibraryError extends Error {}

export function parseServiceAccountKey(text: string) {
  try {
    const { type, client_email, private_key } = JSON.parse(text);
    if (
      type === 'service_account' &&
      z.email().max(254).safeParse(client_email).success &&
      typeof private_key === 'string' &&
      /^-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(private_key) &&
      createPrivateKey(private_key).asymmetricKeyType === 'rsa'
    ) {
      return { clientEmail: client_email as string, privateKey: private_key };
    }
  } catch {
    /* reject malformed JSON and PEM identically */
  }
  throw new LibraryError(keyError);
}
type Account = ReturnType<typeof parseServiceAccountKey>;
export interface DriveTransport {
  request: typeof publicRequest;
  stream: typeof publicStream;
}
const network = { request: publicRequest, stream: publicStream };
const fileSchema = z.object({
  id: z.string().regex(driveId),
  name: z.string().min(1).max(1024),
  mimeType: z.string().optional(),
  size: z.string().regex(/^\d+$/).optional(),
  sha256Checksum: z.string().optional(),
  modifiedTime: z.string().optional(),
  trashed: z.boolean().optional(),
});
type DriveFile = z.infer<typeof fileSchema>;
const pageSchema = z.object({
  files: z.array(fileSchema).max(1000),
  nextPageToken: z.string().max(8192).optional(),
});
const tokenSchema = z.object({
  access_token: z.string().min(1).regex(/^\S+$/),
  expires_in: z.number().int().positive(),
});

function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function decode<T>(text: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(parseJson(text));
  if (!parsed.success) throw new LibraryError(invalidResponse);
  return parsed.data;
}
function assertion(key: Account, now: number) {
  const iat = Math.floor(now / 1000) - 60;
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const header = encode({ alg: 'RS256', typ: 'JWT' });
  const claims = encode({
    iss: key.clientEmail,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: tokenUrl,
    iat,
    exp: iat + 3600,
  });
  const unsigned = header + '.' + claims;
  return (
    unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), key.privateKey).toString('base64url')
  );
}
function checkedId(id: string) {
  if (!driveId.test(id)) throw new LibraryError('Enter a valid Google Drive ID.');
  return id;
}
function fileUrl(id: string, query: Record<string, string>) {
  return (
    filesUrl +
    '/' +
    checkedId(id) +
    '?' +
    new URLSearchParams({ ...query, supportsAllDrives: 'true' })
  );
}
async function errorReason(response: NetworkResponse | StreamResponse) {
  let text = '';
  if ('text' in response) text = response.text;
  else {
    try {
      for await (const chunk of response.body) {
        text += chunk.toString();
        if (text.length > 64 * 1024) return;
      }
    } catch {
      return;
    }
  }
  return parseJson(text)?.error?.errors?.[0]?.reason;
}

type Controls = { signal?: AbortSignal; deadline?: number };
function transientTransport(error: unknown) {
  if (error instanceof UnsentTimeout) return true;
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return (
    ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE'].includes(code ?? '') ||
    error.message === 'socket hang up'
  );
}
type Token = { value: string; refreshAt: number };

// One cache per app. A refresh holds the decrypted key only for the lifetime of its client.
export function createDriveClient(
  transport: DriveTransport = network,
  clock = Date.now,
  sleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal }),
) {
  const tokens = new Map<string, Token>();
  function forget() {
    tokens.clear();
  }

  function forKey(key: Account) {
    const fingerprint = createHash('sha256')
      .update(key.clientEmail)
      .update(key.privateKey)
      .digest('hex');
    async function exchange(controls: Controls) {
      const now = clock();
      const cached = tokens.get(fingerprint);
      if (cached && cached.refreshAt > now) return cached.value;
      const response = await transport.request(tokenUrl, {
        ...controls,
        method: 'POST',
        followRedirects: false,
        maxBytes: 32_768,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: assertion(key, now),
        }).toString(),
      });
      if (response.status === 429 || response.status >= 500) return null;
      if (response.status !== 200) throw new LibraryError(signInError);
      const token = decode(response.text, tokenSchema);
      tokens.set(fingerprint, {
        value: token.access_token,
        refreshAt: now + (token.expires_in - 300) * 1000,
      });
      return token.access_token;
    }

    async function retryable(response: NetworkResponse | StreamResponse) {
      const { status } = response;
      const reason = await errorReason(response);
      if (reason === 'downloadQuotaExceeded')
        throw new LibraryError(
          'Google has limited downloads of this file for now. Try again later.',
        );
      if (reason === 'cannotDownloadAbusiveFile')
        throw new LibraryError(
          'Google has flagged this file and will not let the app download it.',
        );
      if (
        status === 404 ||
        reason === 'notFound' ||
        (status === 403 && (reason === 'forbidden' || reason === 'insufficientPermissions'))
      )
        throw new LibraryError(missing);
      return (
        status === 429 ||
        status >= 500 ||
        reason === 'userRateLimitExceeded' ||
        reason === 'rateLimitExceeded'
      );
    }

    async function send<T extends NetworkResponse | StreamResponse>(
      request: (authorization: string) => Promise<T>,
      controls: Controls = {},
    ): Promise<T> {
      let renewed = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          controls.signal?.throwIfAborted();
          if (controls.deadline !== undefined && clock() >= controls.deadline)
            throw new LibraryError('The download timed out.');
          const token = await exchange(controls);
          if (token) {
            const response = await request('Bearer ' + token);
            if (response.status >= 200 && response.status < 300) return response;
            if (response.status === 401) {
              if ('body' in response) response.body.destroy();
              tokens.delete(fingerprint);
              if (renewed) throw new LibraryError(signInError);
              renewed = true;
              continue;
            }
            if (!(await retryable(response)))
              throw new LibraryError(
                'Google Drive refused the request. Check the folder and service account.',
              );
          }
        } catch (error) {
          if (error instanceof LibraryError) throw error;
          if (controls.signal?.aborted) throw new LibraryError('The download was cancelled.');
          if (!transientTransport(error) || attempt === 3) throw new LibraryError(unavailable);
        }
        if (attempt < 3) {
          const wait = 500 * 2 ** attempt + Math.floor(Math.random() * 250);
          if (controls.deadline !== undefined && clock() + wait >= controls.deadline)
            throw new LibraryError('The download timed out.');
          try {
            await sleep(wait, controls.signal);
          } catch {
            throw new LibraryError(
              controls.signal?.aborted ? 'The download was cancelled.' : unavailable,
            );
          }
        }
      }
      throw new LibraryError('Google Drive is busy. Try again later.');
    }

    async function read(url: string, maxBytes = 2_000_000, controls: Controls = {}) {
      const result = await send(
        (Authorization) =>
          transport.request(url, {
            ...controls,
            headers: { Authorization },
            maxBytes,
            followRedirects: false,
          }),
        controls,
      );
      return result.text;
    }
    async function listFolder(folderId: string) {
      const query = new URLSearchParams({
        q: "'" + checkedId(folderId) + "' in parents and trashed = false",
        pageSize: '1000',
        fields: 'nextPageToken,files(id,name,mimeType,size,sha256Checksum,modifiedTime)',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      const files: DriveFile[] = [];
      for (let i = 0; i < 50; i++) {
        const page = decode(await read(filesUrl + '?' + query), pageSchema);
        files.push(...page.files);
        if (!page.nextPageToken) return files;
        query.set('pageToken', page.nextPageToken);
      }
      throw new LibraryError('The folder has too many pages. Check the Lead Library folder.');
    }
    async function listTree(rootId: string) {
      const root = await listFolder(rootId);
      const folders = root.filter((f) => f.mimeType === folderMime);
      const services = new Map<string, DriveFile[]>();
      let count = root.length;
      if (folders.length > 100)
        throw new LibraryError('The Lead Library has too many service folders.');
      for (const folder of folders) {
        const files = await listFolder(folder.id);
        count += files.length;
        if (count > 50_000) throw new LibraryError('The Lead Library has too many files.');
        services.set(folder.id, files);
      }
      return { root, services };
    }
    async function getMetadata(id: string, controls?: Controls) {
      return decode(
        await read(
          fileUrl(id, {
            fields: 'id,name,size,sha256Checksum,modifiedTime,trashed',
          }),
          undefined,
          controls,
        ),
        fileSchema,
      );
    }
    function downloadSmall(id: string, maxBytes = manifestLimit) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
        throw new LibraryError('Invalid download size.');
      return read(fileUrl(id, { alt: 'media' }), Math.min(maxBytes, manifestLimit));
    }
    async function streamFile(
      id: string,
      options: Controls & { offset?: number; maxBytes?: number } = {},
    ) {
      const url = fileUrl(id, { alt: 'media' });
      const { offset, maxBytes = csvLimit, signal, deadline } = options;
      const headers: Record<string, string> = {};
      if (offset !== undefined) {
        if (!Number.isSafeInteger(offset) || offset < 0)
          throw new LibraryError('Invalid download offset.');
        headers.Range = 'bytes=' + offset + '-';
      }
      const response = await send(
        (Authorization) =>
          transport.stream(url, {
            headers: { Authorization, ...headers },
            maxBytes: Math.min(maxBytes, csvLimit),
            signal,
            deadline,
          }),
        { signal, deadline },
      );
      if (
        offset !== undefined &&
        (response.status !== 206 ||
          !response.headers['content-range']?.startsWith('bytes ' + offset + '-'))
      ) {
        response.body.destroy();
        throw new LibraryError(
          'Google Drive could not resume this file at the requested position.',
        );
      }
      return response.body;
    }
    return { listFolder, listTree, getMetadata, downloadSmall, streamFile };
  }
  return { forKey, forget };
}
export type LibraryDrive = ReturnType<ReturnType<typeof createDriveClient>['forKey']>;
