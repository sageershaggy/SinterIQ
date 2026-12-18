import { createHash, randomBytes } from 'node:crypto';
import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import type { DB, Secrets } from './database';
import { companyName } from './extension-status';
import { formatIcsUtc } from './ics';
import { publicRequest, type NetworkResponse } from './network';
import { HttpError } from './validation';
import { notifyLead } from './workspace';

export type IntegrationRequest = (
  url: string,
  options: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    headers: Record<string, string>;
    body?: string;
    followRedirects: false;
    timeout: number;
    maxBytes: number;
  },
) => Promise<NetworkResponse>;
export interface IntegrationOptions {
  db: DB;
  secrets: Secrets;
  origin: string;
  clock: () => number;
  request: IntegrationRequest;
}
// network.ts passes the method to Node unchanged. Keep its DNS pinning,
// deadlines and response limits for Graph and Calendar edits as well.
export const integrationRequest = publicRequest as IntegrationRequest;
const apps = {
  google: {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    events: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    scope: 'https://www.googleapis.com/auth/calendar.events.owned',
  },
  microsoft: {
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    events: 'https://graph.microsoft.com/v1.0/me/calendar/events',
    scope: 'offline_access https://graph.microsoft.com/Calendars.ReadWrite',
  },
};
type Config = { provider: keyof typeof apps; credentials: string };
type Tokens = { access_token: string; refresh_token: string };
const random = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const field = z.string().trim().min(1).max(4096);
const day = 86400000;
const account = '/api/account/calendar';
const msUidProp = 'String {00020329-0000-0000-C000-000000000046} Name imtCallUid';
const unavailable = () => new HttpError(409, 'Calendar sync is unavailable.');
const live = ` FROM calendar_outbox o JOIN calendar_connections k ON k.account_id=o.account_id
 JOIN sales_calls c ON c.project_id=o.project_id AND c.lead_id=o.lead_id AND c.id=o.call_id AND c.caller_id=o.account_id
 JOIN accounts a ON a.id=o.account_id JOIN projects p ON p.id=o.project_id
 JOIN leads l ON l.project_id=o.project_id AND l.id=o.lead_id
 WHERE p.archived_at IS NULL AND l.archived_at IS NULL AND a.active=1 AND a.removed_at IS NULL
 AND (a.role='admin' OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=o.project_id AND m.account_id=a.id))`;
interface Work {
  project_id: number;
  lead_id: number;
  account_id: number;
  root_id: number;
  call_id: number;
  event_id: string | null;
  version: number;
  queued: number;
  attempts: number;
  lease: number;
  generation: string;
  tokens: string | null;
  expires: number;
  scheduled_at: string;
  status: string;
}
class Revoked extends Error {}
class Gone extends Error {}
export function installCalendar(app: Express, options: IntegrationOptions) {
  const { db, secrets, origin, clock, request } = options;
  db.function('calendar_now', clock);
  const redirect_uri = origin + '/calendar/return';
  const config = () =>
    db.prepare('SELECT provider,credentials FROM calendar_config').get() as Config | undefined;
  const credentials = (cfg: Config) =>
    JSON.parse(secrets.decrypt(cfg.credentials)) as { client_id: string; client_secret: string };
  const encrypt = (data: object) => secrets.encrypt(JSON.stringify(data));
  const reset = () =>
    db.exec(
      'DELETE FROM calendar_states; DELETE FROM calendar_connections; DELETE FROM calendar_config;',
    );
  app.put('/api/settings/calendar', adminOnly, (req, res) => {
    const { provider, ...values } = z
      .object({ provider: z.enum(['google', 'microsoft']), client_id: field, client_secret: field })
      .strict()
      .parse(req.body);
    if (!origin) throw new HttpError(409, 'Set the workspace origin first.');
    db.transaction(() => {
      reset();
      db.prepare('INSERT INTO calendar_config VALUES(1,?,?)').run(provider, encrypt(values));
    })();
    res.json({ saved: true });
  });
  app.delete('/api/settings/calendar', adminOnly, (_req, res) => {
    db.transaction(reset)();
    res.json({ saved: false });
  });
  app.get(account, (req, res) => {
    const cfg = config();
    if (!cfg || req.viewAs || !origin) return void res.json({ saved: false });
    const connection = db
      .prepare('SELECT tokens IS NOT NULL connected FROM calendar_connections WHERE account_id=?')
      .get(req.user.id) as { connected: number } | undefined;
    const failures = db
      .prepare(
        `SELECT o.call_id,o.project_id,o.lead_id,c.scheduled_at,'Calendar not updated' message ${live}
 AND o.account_id=? AND o.failed=1 ORDER BY o.queued DESC`,
      )
      .all(req.user.id);
    res.json({
      saved: true,
      provider: cfg.provider,
      connected: !!connection?.connected,
      revoked: !!connection && !connection.connected,
      failures,
    });
  });

  async function exchange(cfg: Config, params: Record<string, string>) {
    const response = await request(apps[cfg.provider].token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...credentials(cfg), ...params }).toString(),
      timeout: 8000,
      maxBytes: 64000,
      followRedirects: false,
    });
    const data = JSON.parse(response.text);
    if (data.error === 'invalid_grant') throw new Revoked();
    if (response.status !== 200) throw unavailable();
    const result = z
      .object({
        access_token: z.string().min(1),
        refresh_token: z.string().min(1).optional(),
        expires_in: z.number().positive().default(3600),
      })
      .parse(data);
    const refresh_token = result.refresh_token ?? params.refresh_token;
    if (!refresh_token) throw unavailable();
    return {
      tokens: { access_token: result.access_token, refresh_token },
      expires: clock() + result.expires_in * 1000,
    };
  }
  app.post(account + '/connect', (req, res) => {
    const cfg = config();
    if (!cfg || !origin) throw unavailable();
    const state = random(),
      verifier = random();
    db.prepare('INSERT OR REPLACE INTO calendar_states VALUES(?,?,?,?)').run(
      req.sessionHash,
      hash(state),
      secrets.encrypt(verifier),
      clock() + 600000,
    );
    const provider = apps[cfg.provider];
    const params = new URLSearchParams({
      client_id: credentials(cfg).client_id,
      redirect_uri,
      response_type: 'code',
      scope: provider.scope,
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
      ...(cfg.provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : {}),
    });
    res.json({ url: provider.auth + '?' + params });
  });
  // Strict cookies are absent on the provider redirect. Only the subsequent
  // same-origin POST with CSRF, session and one-use state can finish pairing.
  app.get('/calendar/return', (req, res) => {
    const { code, state } = req.query;
    const params = new URLSearchParams({ section: 'calendar' });
    if (typeof code === 'string' && typeof state === 'string') {
      params.set('code', code);
      params.set('state', state);
    } else {
      params.set('cancelled', '1');
    }
    res.set('Cache-Control', 'no-store').redirect('/#settings?' + params);
  });
  app.post(account + '/callback', async (req, res) => {
    const { state, code } = z
      .object({ state: field, code: z.string().min(1).max(16384) })
      .strict()
      .parse(req.body);
    const cfg = config();
    const key = hash(state);
    const pending = db
      .prepare(
        `UPDATE calendar_states SET expires=0 WHERE session_hash=? AND state_hash=? AND expires>? RETURNING verifier`,
      )
      .get(req.sessionHash, key, clock()) as { verifier: string } | undefined;
    if (!pending || !cfg || !origin)
      throw new HttpError(400, 'Start the calendar connection again.');
    try {
      const { tokens, expires } = await exchange(cfg, {
        grant_type: 'authorization_code',
        code,
        redirect_uri,
        code_verifier: secrets.decrypt(pending.verifier),
      });
      db.transaction(() => {
        const valid = db
          .prepare(
            `DELETE FROM calendar_states WHERE session_hash=? AND state_hash=? AND EXISTS(
 SELECT 1 FROM sessions s JOIN accounts a ON s.account_id=a.id WHERE s.token_hash=? AND a.id=? AND s.expires_at>? AND s.view_as_account_id IS NULL AND a.active=1 AND a.removed_at IS NULL)`,
          )
          .run(req.sessionHash, key, req.sessionHash, req.user.id, Date.now());
        if (!valid.changes) throw unavailable();
        db.prepare(
          `INSERT INTO calendar_connections(account_id,tokens,expires,generation) VALUES(?,?,?,?)
           ON CONFLICT(account_id) DO UPDATE SET tokens=excluded.tokens,expires=excluded.expires,generation=excluded.generation`,
        ).run(req.user.id, encrypt(tokens), expires, random());
        db.prepare(
          'UPDATE calendar_outbox SET due=0 WHERE account_id=? AND due IS NOT NULL AND failed=0',
        ).run(req.user.id);
      })();
      res.json({ connected: true });
    } catch {
      throw new HttpError(409, 'Could not connect your calendar. Start again.');
    }
  });
  app.delete(account, (req, res) => {
    db.transaction(() => {
      db.prepare(
        'DELETE FROM calendar_states WHERE session_hash IN (SELECT token_hash FROM sessions WHERE account_id=?)',
      ).run(req.user.id);
      db.prepare('DELETE FROM calendar_connections WHERE account_id=?').run(req.user.id);
    })();
    res.json({ connected: false });
  });

  const where = 'project_id=? AND lead_id=? AND root_id=? AND account_id=?';
  const keys = (w: Work) => [w.project_id, w.lead_id, w.root_id, w.account_id];
  async function deliver(w: Work, cfg: Config) {
    const google = cfg.provider === 'google';
    const base = apps[cfg.provider].events;
    // Same root and hostname as the ICS export. MS Graph assigns iCalUId
    // itself, so transactionId carries our stable appointment identity.
    const uid =
      'sales-call-' +
      w.project_id +
      '-' +
      w.lead_id +
      '-' +
      w.root_id +
      '@' +
      new URL(origin).hostname;
    const active = () =>
      db
        .prepare(
          `SELECT 1 ${live} AND o.project_id=? AND o.lead_id=? AND o.root_id=? AND o.account_id=? AND o.version=? AND k.generation=? AND k.tokens IS NOT NULL`,
        )
        .get(...keys(w), w.version, w.generation);
    if (!w.tokens || !active()) throw unavailable();
    let tokens = JSON.parse(secrets.decrypt(w.tokens)) as Tokens;
    async function refresh() {
      const result = await exchange(cfg, {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      });
      tokens = result.tokens;
      db.prepare(
        'UPDATE calendar_connections SET tokens=?,expires=? WHERE account_id=? AND generation=?',
      ).run(encrypt(tokens), result.expires, w.account_id, w.generation);
    }
    if (w.expires <= clock() + 30000) await refresh();
    async function send(
      method: 'POST' | 'GET' | 'PATCH' | 'DELETE',
      suffix: string,
      data?: object,
    ) {
      const attempt = () => {
        if (!active()) throw unavailable();
        return request(base + suffix, {
          method,
          headers: {
            Authorization: 'Bearer ' + tokens.access_token,
            'Content-Type': 'application/json',
          },
          body: data ? JSON.stringify(data) : undefined,
          timeout: 8000,
          maxBytes: 128000,
          followRedirects: false,
        });
      };
      let response = await attempt();
      if (response.status === 401) {
        await refresh();
        response = await attempt();
      }
      if (response.status === 401) throw new Revoked();
      if (method === 'DELETE' && [404, 410].includes(response.status)) return {};
      if (method === 'PATCH' && [404, 410].includes(response.status)) throw new Gone();
      if (response.status < 200 || response.status >= 300) throw unavailable();
      return response.text ? JSON.parse(response.text) : {};
    }
    async function lookupGoogle(): Promise<{ id: string; cancelled: boolean } | null> {
      const found = await send(
        'GET',
        '?iCalUID=' + encodeURIComponent(uid) + '&showDeleted=true&fields=items(id,status)',
      );
      const items = Array.isArray(found.items)
        ? (found.items as Array<{ id?: unknown; status?: unknown }>)
        : [];
      const item =
        items.find((ev) => typeof ev.id === 'string' && ev.status !== 'cancelled') ??
        items.find((ev) => typeof ev.id === 'string');
      return item && typeof item.id === 'string'
        ? { id: item.id, cancelled: item.status === 'cancelled' }
        : null;
    }
    async function lookupMicrosoft(): Promise<string | null> {
      const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${msUidProp}' and ep/value eq '${uid.replace(/'/g, "''")}')`;
      const found = await send('GET', '?$filter=' + encodeURIComponent(filter) + '&$select=id');
      const items = Array.isArray(found.value)
        ? (found.value as Array<{ id?: unknown }>)
        : [];
      const item = items.find((ev) => typeof ev.id === 'string');
      return item && typeof item.id === 'string' ? item.id : null;
    }
    const remove = ['CANCELLED', 'MOVED'].includes(w.status);
    let id = w.event_id;
    let cancelled = false;
    let lookedUp = false;
    if (!id) {
      if (google) {
        // Recover a create that succeeded just before a timeout or process exit,
        // including cancelled tombstones so we restore or skip deletion cleanly.
        const existing = await lookupGoogle();
        lookedUp = true;
        id = existing?.id ?? null;
        cancelled = existing?.cancelled ?? false;
      } else if (w.attempts > 0 || w.version > 1 || w.lease > 0 || remove) {
        // Recover a Microsoft Graph event created before a timeout or crash via our extended property.
        id = await lookupMicrosoft();
        lookedUp = true;
      }
    }
    if (remove) {
      if (id && !cancelled) await send('DELETE', '/' + encodeURIComponent(id));
      return null;
    }
    const start = Date.parse(w.scheduled_at),
      end = start + 1800000;
    const subject = 'Call with ' + companyName(db, w.project_id, w.lead_id);
    const link = origin + '/#projects/' + w.project_id + '/leads/' + w.lead_id;
    const time = (ms: number) =>
      google
        ? { dateTime: new Date(ms).toISOString() }
        : {
            dateTime: formatIcsUtc(ms).replace(/(....)(..)(..)T(..)(..)(..)Z/, '$1-$2-$3T$4:$5:$6'),
            timeZone: 'UTC',
          };
    const payload = {
      start: time(start),
      end: time(end),
      ...(google
        ? { summary: subject, description: link, status: 'confirmed' }
        : { subject, body: { contentType: 'text', content: link } }),
    };
    async function create(recreated = false) {
      const result = await send(
        'POST',
        google ? '/import' : '',
        google
          ? { ...payload, iCalUID: uid }
          : {
              ...payload,
              transactionId: recreated ? `${uid}:v${w.version}` : uid,
              singleValueExtendedProperties: [{ id: msUidProp, value: uid }],
            },
      );
      return field.parse(result.id);
    }
    if (id) {
      try {
        await send('PATCH', '/' + encodeURIComponent(id), payload);
        return id;
      } catch (error) {
        if (!(error instanceof Gone)) throw error;
        if (!lookedUp) {
          const recovered = google ? ((await lookupGoogle())?.id ?? null) : await lookupMicrosoft();
          if (recovered && recovered !== id) {
            try {
              await send('PATCH', '/' + encodeURIComponent(recovered), payload);
              return recovered;
            } catch (retryError) {
              if (!(retryError instanceof Gone)) throw retryError;
            }
          }
        }
        return create(true);
      }
    }
    return create(false);
  }

  let running = false;
  async function tick() {
    if (running || !db.open || !origin) return;
    const cfg = config();
    if (!cfg) return;
    running = true;
    try {
      for (let i = 0; i < 20 && db.open && config()?.credentials === cfg.credentials; i++) {
        const now = clock();
        const w = db
          .transaction(() => {
            const job = db
              .prepare(
                `SELECT o.*,k.generation,k.tokens,k.expires,c.scheduled_at,c.status ${live}
 AND o.due IS NOT NULL AND (o.due<=? OR o.queued<=?) AND o.lease<=? ORDER BY o.due LIMIT 1`,
              )
              .get(now, now - day, now) as Work | undefined;
            if (job)
              db.prepare('UPDATE calendar_outbox SET lease=? WHERE ' + where).run(
                now + 120000,
                ...keys(job),
              );
            return job;
          })
          .immediate();
        if (!w) break;
        const update = (fields: string, ...params: unknown[]) =>
          db
            .prepare(
              `UPDATE calendar_outbox SET lease=0,${fields} WHERE ${where}
 AND EXISTS(SELECT 1 FROM calendar_connections WHERE account_id=? AND generation=?)`,
            )
            .run(...params, ...keys(w), w.account_id, w.generation);
        if (w.queued <= now - day) {
          db.transaction(() => {
            if (update('failed=1,due=NULL').changes)
              notifyLead(
                db,
                w.project_id,
                w.lead_id,
                'call',
                'Calendar not updated · ' + w.scheduled_at,
                w.account_id,
              );
          })();
          continue;
        }
        try {
          const event = await deliver(w, cfg);
          if (db.open)
            update('event_id=?,due=CASE WHEN version=? THEN NULL ELSE due END', event, w.version);
        } catch (error) {
          if (!db.open) return;
          if (error instanceof Revoked)
            db.prepare(
              'UPDATE calendar_connections SET tokens=NULL WHERE account_id=? AND generation=?',
            ).run(w.account_id, w.generation);
          update(
            'due=CASE WHEN version=? THEN ? ELSE due END,attempts=attempts+1',
            w.version,
            clock() + Math.min(3600000, 30000 * 2 ** w.attempts),
          );
        }
      }
    } finally {
      running = false;
    }
  }
  return { tick };
}
