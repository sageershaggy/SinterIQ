import crypto from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import {
  upworkIntervals,
  type UpworkPullIntervalMinutes,
  type UpworkSettings,
} from '../shared/upwork';
import { adminOnly } from './auth';
import { audit, hash, type DB, type Secrets } from './database';
import { publicRequest } from './network';
import { HttpError } from './validation';

export const UPWORK_AUTHORIZE_URL = 'https://www.upwork.com/ab/account-security/oauth2/authorize';
export const UPWORK_TOKEN_URL = 'https://www.upwork.com/api/v3/oauth2/token';
export const UPWORK_GRAPHQL_URL = 'https://api.upwork.com/graphql';

export interface UpworkTokens {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

export type UpworkTokenExchange = (params: {
  grant_type: 'authorization_code' | 'refresh_token';
  client_id: string;
  client_secret: string;
  code?: string;
  redirect_uri?: string;
  refresh_token?: string;
}) => Promise<UpworkTokens>;

export type UpworkGraphqlRequest = (params: {
  accessToken: string;
  query: string;
  variables?: Record<string, unknown>;
}) => Promise<unknown>;

export const defaultUpworkTokenExchange: UpworkTokenExchange = async (params) => {
  const form = new URLSearchParams();
  form.set('grant_type', params.grant_type);
  form.set('client_id', params.client_id);
  form.set('client_secret', params.client_secret);
  if (params.code) form.set('code', params.code);
  if (params.redirect_uri) form.set('redirect_uri', params.redirect_uri);
  if (params.refresh_token) form.set('refresh_token', params.refresh_token);

  const response = await publicRequest(UPWORK_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
    followRedirects: false,
    timeout: 20_000,
    connectTimeout: 8_000,
    maxBytes: 250_000,
  });
  if (response.status < 200 || response.status >= 300)
    throw new HttpError(502, 'Upwork OAuth token request failed.');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(response.text) as Record<string, unknown>;
  } catch {
    throw new HttpError(502, 'Upwork OAuth returned an unreadable response.');
  }
  if (typeof parsed.access_token !== 'string' || !parsed.access_token.trim())
    throw new HttpError(502, 'Upwork OAuth did not return an access token.');
  return {
    access_token: parsed.access_token.trim(),
    refresh_token:
      typeof parsed.refresh_token === 'string' && parsed.refresh_token.trim()
        ? parsed.refresh_token.trim()
        : undefined,
    expires_in:
      typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in)
        ? parsed.expires_in
        : undefined,
  };
};

export const defaultUpworkGraphql: UpworkGraphqlRequest = async ({
  accessToken,
  query,
  variables,
}) => {
  const response = await publicRequest(UPWORK_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, variables: variables ?? {} }),
    followRedirects: false,
    timeout: 25_000,
    connectTimeout: 8_000,
    maxBytes: 3_000_000,
  });
  if (response.status === 401 || response.status === 403)
    throw new HttpError(502, 'Upwork rejected the access token. Reconnect Upwork in Workspace settings.');
  if (response.status === 429)
    throw new HttpError(429, 'Upwork rate limit reached. Try again shortly.');
  if (response.status < 200 || response.status >= 300)
    throw new HttpError(502, 'Upwork GraphQL request failed.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    throw new HttpError(502, 'Upwork GraphQL returned an unreadable response.');
  }
  const errors =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { errors?: unknown }).errors)
      ? ((parsed as { errors: unknown[] }).errors as Array<{ message?: unknown }>)
      : [];
  if (errors.length) {
    throw new HttpError(
      502,
      'Upwork GraphQL reported an error. Confirm the "Read marketplace Job Postings" scope is enabled.',
    );
  }
  return parsed;
};

function readSetting(db: DB, key: string): string {
  return (
    (db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined)
      ?.value || ''
  );
}

function writeSetting(db: DB, key: string, value: string) {
  db.prepare(
    'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(key, value);
}

function decryptSafe(secrets: Secrets, value: string): string {
  if (!value) return '';
  try {
    return secrets.decrypt(value);
  } catch {
    return '';
  }
}

export function getUpworkCredentials(db: DB, secrets: Secrets) {
  const savedClientId = decryptSafe(secrets, readSetting(db, 'upwork_client_id'));
  const savedClientSecret = decryptSafe(secrets, readSetting(db, 'upwork_client_secret'));
  const savedAccessToken = decryptSafe(secrets, readSetting(db, 'upwork_access_token'));
  const savedRefreshToken = decryptSafe(secrets, readSetting(db, 'upwork_refresh_token'));
  const expiresAt = readSetting(db, 'upwork_token_expires_at') || null;
  const rawInterval = Number(readSetting(db, 'upwork_default_interval_minutes') || '30');
  const defaultInterval = (
    upworkIntervals.includes(rawInterval as UpworkPullIntervalMinutes) ? rawInterval : 30
  ) as UpworkPullIntervalMinutes;

  const envClientId = process.env.UPWORK_CLIENT_ID?.trim() || '';
  const envClientSecret = process.env.UPWORK_CLIENT_SECRET?.trim() || '';
  const envAccessToken = process.env.UPWORK_ACCESS_TOKEN?.trim() || '';
  const envRefreshToken = process.env.UPWORK_REFRESH_TOKEN?.trim() || '';

  const hasSaved = Boolean(savedClientId || savedClientSecret || savedAccessToken || savedRefreshToken);
  const hasEnv = Boolean(envClientId || envClientSecret || envAccessToken || envRefreshToken);

  return {
    clientId: savedClientId || envClientId,
    clientSecret: savedClientSecret || envClientSecret,
    accessToken: savedAccessToken || envAccessToken,
    refreshToken: savedRefreshToken || envRefreshToken,
    tokenExpiresAt: savedAccessToken ? expiresAt : null,
    defaultInterval,
    source: hasSaved ? ('saved' as const) : hasEnv ? ('environment' as const) : ('none' as const),
  };
}

type UpworkStatus = NonNullable<UpworkSettings['status']>;
const statusFingerprint = (clientId: string, accessToken: string) =>
  hash(clientId + '\n' + accessToken);

function readStatus(db: DB, clientId: string, accessToken: string): UpworkStatus | null {
  const raw = readSetting(db, 'upwork_status');
  if (!raw || !accessToken) return null;
  try {
    const saved = JSON.parse(raw) as UpworkStatus & { fingerprint: string };
    if (saved.fingerprint !== statusFingerprint(clientId, accessToken)) return null;
    const { fingerprint: _omit, ...status } = saved;
    return status;
  } catch {
    return null;
  }
}

function recordStatus(db: DB, clientId: string, accessToken: string, status: UpworkStatus) {
  writeSetting(
    db,
    'upwork_status',
    JSON.stringify({ ...status, fingerprint: statusFingerprint(clientId, accessToken) }),
  );
}

export function upworkCallbackUrl(origin?: string) {
  const base = (origin || process.env.INNOVISTA_ORIGIN || 'http://127.0.0.1:3000').replace(
    /\/+$/,
    '',
  );
  return base + '/api/integrations/upwork/callback';
}

export function getUpworkSettings(db: DB, secrets: Secrets, origin?: string): UpworkSettings {
  const creds = getUpworkCredentials(db, secrets);
  return {
    has_credentials: Boolean(creds.clientId && creds.clientSecret),
    client_id_preview: creds.clientId ? '••••' + creds.clientId.slice(-4) : '',
    has_client_secret: Boolean(creds.clientSecret),
    connected: Boolean(creds.accessToken),
    has_refresh_token: Boolean(creds.refreshToken),
    token_expires_at: creds.tokenExpiresAt,
    default_interval_minutes: creds.defaultInterval,
    callback_url: upworkCallbackUrl(origin),
    source: creds.source,
    status: readStatus(db, creds.clientId, creds.accessToken),
  };
}

export async function getValidUpworkAccessToken(
  db: DB,
  secrets: Secrets,
  tokenExchange: UpworkTokenExchange = defaultUpworkTokenExchange,
): Promise<string> {
  const creds = getUpworkCredentials(db, secrets);
  if (!creds.accessToken && !creds.refreshToken)
    throw new HttpError(400, 'Connect Upwork in Workspace settings first.');

  const expiringSoon =
    creds.tokenExpiresAt !== null &&
    !Number.isNaN(Date.parse(creds.tokenExpiresAt)) &&
    Date.parse(creds.tokenExpiresAt) - Date.now() < 120_000;

  if (creds.accessToken && !expiringSoon) return creds.accessToken;

  if (!creds.refreshToken || !creds.clientId || !creds.clientSecret) {
    if (creds.accessToken) return creds.accessToken;
    throw new HttpError(400, 'Upwork token expired. Reconnect Upwork in Workspace settings.');
  }

  const refreshed = await tokenExchange({
    grant_type: 'refresh_token',
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
  });

  const nextExpiry = refreshed.expires_in
    ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
    : '';
  db.transaction(() => {
    writeSetting(db, 'upwork_access_token', secrets.encrypt(refreshed.access_token));
    if (refreshed.refresh_token)
      writeSetting(db, 'upwork_refresh_token', secrets.encrypt(refreshed.refresh_token));
    writeSetting(db, 'upwork_token_expires_at', nextExpiry);
  })();
  return refreshed.access_token;
}

const cleanToken = (value: string) => value.replace(/\s+/g, '');
const settingsInput = z
  .object({
    client_id: z.string().max(300).transform(cleanToken).optional(),
    client_secret: z.string().max(400).transform(cleanToken).optional(),
    access_token: z.string().max(2000).transform(cleanToken).optional(),
    refresh_token: z.string().max(2000).transform(cleanToken).optional(),
    default_interval_minutes: z
      .number()
      .int()
      .refine(
        (v): v is UpworkPullIntervalMinutes =>
          upworkIntervals.includes(v as UpworkPullIntervalMinutes),
        'Choose a supported polling interval.',
      )
      .optional(),
    clear_credentials: z.boolean().default(false),
    disconnect: z.boolean().default(false),
  })
  .strict();

const HEALTH_CHECK_QUERY = `query {
  marketplaceJobPostingsSearch(
    marketPlaceJobFilter: { pagination_eq: { first: 1, after: "0" } }
    searchType: USER_JOBS_SEARCH
    sortAttributes: [{ field: RECENCY }]
  ) {
    totalCount
  }
}`;

export function installUpworkSettings(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    limit: RequestHandler;
    graphql?: UpworkGraphqlRequest;
    tokenExchange?: UpworkTokenExchange;
  },
) {
  const { db, secrets, limit } = deps;
  const graphql = deps.graphql ?? defaultUpworkGraphql;
  const tokenExchange = deps.tokenExchange ?? defaultUpworkTokenExchange;

  // Ephemeral single-use OAuth states: state -> { userId, redirectUri, expiresAt }
  const oauthStates = new Map<string, { userId: number; redirectUri: string; expiresAt: number }>();
  function pruneStates() {
    const nowMs = Date.now();
    for (const [k, v] of oauthStates) if (v.expiresAt <= nowMs) oauthStates.delete(k);
  }

  function requestOrigin(req: { protocol: string; get: (h: string) => string | undefined }) {
    if (process.env.INNOVISTA_ORIGIN) return process.env.INNOVISTA_ORIGIN;
    const host = req.get('host');
    return host ? `${req.protocol}://${host}` : undefined;
  }

  app.get('/api/settings/upwork', adminOnly, (req, res) => {
    res.json(getUpworkSettings(db, secrets, requestOrigin(req)));
  });

  app.put('/api/settings/upwork', adminOnly, (req, res) => {
    const input = settingsInput.parse(req.body);
    db.transaction(() => {
      if (input.clear_credentials) {
        writeSetting(db, 'upwork_client_id', '');
        writeSetting(db, 'upwork_client_secret', '');
        writeSetting(db, 'upwork_access_token', '');
        writeSetting(db, 'upwork_refresh_token', '');
        writeSetting(db, 'upwork_token_expires_at', '');
        writeSetting(db, 'upwork_status', '');
      } else {
        if (input.disconnect) {
          writeSetting(db, 'upwork_access_token', '');
          writeSetting(db, 'upwork_refresh_token', '');
          writeSetting(db, 'upwork_token_expires_at', '');
          writeSetting(db, 'upwork_status', '');
        }
        if (input.client_id) writeSetting(db, 'upwork_client_id', secrets.encrypt(input.client_id));
        if (input.client_secret)
          writeSetting(db, 'upwork_client_secret', secrets.encrypt(input.client_secret));
        if (input.access_token) {
          writeSetting(db, 'upwork_access_token', secrets.encrypt(input.access_token));
          writeSetting(db, 'upwork_token_expires_at', '');
        }
        if (input.refresh_token)
          writeSetting(db, 'upwork_refresh_token', secrets.encrypt(input.refresh_token));
      }
      if (input.default_interval_minutes !== undefined)
        writeSetting(db, 'upwork_default_interval_minutes', String(input.default_interval_minutes));

      audit(
        db,
        null,
        req.user.name,
        'settings.updated',
        input.clear_credentials
          ? 'Upwork integration credentials removed.'
          : input.disconnect
            ? 'Upwork OAuth connection disconnected.'
            : 'Upwork integration settings updated.',
      );
    })();
    res.json(getUpworkSettings(db, secrets, requestOrigin(req)));
  });

  app.post('/api/settings/upwork/oauth/start', adminOnly, limit, (req, res) => {
    const creds = getUpworkCredentials(db, secrets);
    if (!creds.clientId || !creds.clientSecret)
      throw new HttpError(400, 'Save your Upwork Client ID and Client Secret first.');
    pruneStates();
    const state = crypto.randomBytes(24).toString('hex');
    const redirectUri = upworkCallbackUrl(requestOrigin(req));
    oauthStates.set(state, {
      userId: req.user.id,
      redirectUri,
      expiresAt: Date.now() + 10 * 60_000,
    });
    const url = new URL(UPWORK_AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', creds.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    res.json({ authorize_url: url.href, redirect_uri: redirectUri });
  });

  app.get('/api/integrations/upwork/callback', adminOnly, async (req, res) => {
    pruneStates();
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const pending = oauthStates.get(state);
    oauthStates.delete(state);
    if (!pending || pending.userId !== req.user.id)
      throw new HttpError(400, 'Upwork sign-in state is missing or expired. Start again from Settings.');
    if (oauthError || !code)
      throw new HttpError(400, 'Upwork authorization was cancelled or declined.');

    const creds = getUpworkCredentials(db, secrets);
    if (!creds.clientId || !creds.clientSecret)
      throw new HttpError(400, 'Upwork Client ID and Client Secret are no longer configured.');

    const tokens = await tokenExchange({
      grant_type: 'authorization_code',
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code,
      redirect_uri: pending.redirectUri,
    });
    const expiresAt = tokens.expires_in
      ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      : '';
    db.transaction(() => {
      writeSetting(db, 'upwork_access_token', secrets.encrypt(tokens.access_token));
      if (tokens.refresh_token)
        writeSetting(db, 'upwork_refresh_token', secrets.encrypt(tokens.refresh_token));
      writeSetting(db, 'upwork_token_expires_at', expiresAt);
      recordStatus(db, creds.clientId, tokens.access_token, {
        ok: true,
        message: 'Connected via OAuth 2.0',
        checked_at: new Date().toISOString(),
      });
      audit(db, null, req.user.name, 'settings.updated', 'Upwork OAuth 2.0 account connected.');
    })();
    res.redirect(302, '/#settings?section=upwork');
  });

  app.post('/api/settings/upwork/test', adminOnly, limit, async (req, res) => {
    const creds = getUpworkCredentials(db, secrets);
    const accessToken = await getValidUpworkAccessToken(db, secrets, tokenExchange);
    try {
      await graphql({ accessToken, query: HEALTH_CHECK_QUERY });
      recordStatus(db, creds.clientId, accessToken, {
        ok: true,
        message: 'Connected — marketplace job search ready',
        checked_at: new Date().toISOString(),
      });
    } catch (error) {
      recordStatus(db, creds.clientId, accessToken, {
        ok: false,
        message: error instanceof HttpError ? error.message : 'Upwork GraphQL could not be reached.',
        checked_at: new Date().toISOString(),
      });
      throw error;
    }
    res.json(getUpworkSettings(db, secrets, requestOrigin(req)));
  });
}
